-- 대체복무 공유 캘린더 테이블
-- Supabase 대시보드 → SQL Editor → New query 에 전체를 붙여넣고 Run 하세요.
-- 헬스기록의 posts/community 테이블과 이름이 겹치지 않게 cal_ 로 시작합니다.

create table if not exists cal_members (
  grp text not null check (char_length(grp) <= 40),
  id text not null check (char_length(id) <= 40),
  name text not null check (char_length(name) <= 30),
  org text check (char_length(org) <= 60),
  room text check (char_length(room) <= 60),
  st date,
  en date,
  updated_at timestamptz not null default now(),
  primary key (grp, id)
);

create table if not exists cal_events (
  id uuid primary key default gen_random_uuid(),
  grp text not null check (char_length(grp) <= 40),
  date date not null,
  time text check (char_length(time) <= 5),
  text text not null check (char_length(text) <= 200),
  kind text check (char_length(kind) <= 20),
  owner text not null check (char_length(owner) <= 40),
  done boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists cal_events_grp_date on cal_events (grp, date);

create table if not exists cal_stays (
  grp text not null check (char_length(grp) <= 40),
  member text not null check (char_length(member) <= 40),
  date date not null,
  stay text not null,
  primary key (grp, member, date)
);

create table if not exists cal_memos (
  grp text not null check (char_length(grp) <= 40),
  member text not null check (char_length(member) <= 40),
  week date not null,
  goal text check (char_length(goal) <= 2000),
  memo text check (char_length(memo) <= 2000),
  primary key (grp, member, week)
);

-- 거주 형태는 직접 입력도 가능 (최대 30자)
alter table cal_stays drop constraint if exists cal_stays_stay_check;
alter table cal_stays add constraint cal_stays_stay_check check (char_length(stay) between 1 and 30);

-- ===================== 보안 =====================
-- 누구나 읽을 수는 있지만, 쓰기는 아래 함수(비밀번호 확인)로만 할 수 있습니다.
-- 이 파일 전체를 여러 번 실행해도 괜찮습니다.

create extension if not exists pgcrypto with schema extensions;

alter table cal_members add column if not exists pw_hash text;

create table if not exists cal_sessions (
  token_hash text primary key,
  grp text not null,
  member text not null,
  created_at timestamptz not null default now()
);

alter table cal_members  enable row level security;
alter table cal_events   enable row level security;
alter table cal_stays    enable row level security;
alter table cal_memos    enable row level security;
alter table cal_sessions enable row level security;  -- 정책 없음 = 바깥에서 접근 불가

drop policy if exists "cal public" on cal_members;
drop policy if exists "cal public" on cal_events;
drop policy if exists "cal public" on cal_stays;
drop policy if exists "cal public" on cal_memos;
drop policy if exists "cal read" on cal_members;
drop policy if exists "cal read" on cal_events;
drop policy if exists "cal read" on cal_stays;
drop policy if exists "cal read" on cal_memos;
create policy "cal read" on cal_members for select to anon, authenticated using (true);
create policy "cal read" on cal_events  for select to anon, authenticated using (true);
create policy "cal read" on cal_stays   for select to anon, authenticated using (true);
create policy "cal read" on cal_memos   for select to anon, authenticated using (true);

revoke all on cal_members, cal_events, cal_stays, cal_memos, cal_sessions from anon, authenticated;
grant select (grp, id, name, org, room, st, en, updated_at) on cal_members to anon, authenticated;  -- 비밀번호 열은 안 보임
grant select on cal_events, cal_stays, cal_memos to anon, authenticated;

-- ---------- 내부용 함수 ----------
create or replace function cal_hash(t text) returns text
language sql immutable set search_path = public, extensions
as $$ select encode(extensions.digest(t, 'sha256'), 'hex') $$;

create or replace function cal_new_session(p_grp text, p_member text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  insert into cal_sessions (token_hash, grp, member) values (cal_hash(t), p_grp, p_member);
  return t;
end $$;

create or replace function cal_auth(p_grp text, p_token text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare m text;
begin
  select member into m from cal_sessions where token_hash = cal_hash(coalesce(p_token, '')) and grp = p_grp;
  if m is null then raise exception 'SESSION_INVALID'; end if;
  return m;
end $$;

revoke execute on function cal_new_session(text, text) from public, anon, authenticated;
revoke execute on function cal_auth(text, text) from public, anon, authenticated;

-- ---------- 등록 · 로그인 ----------
create or replace function cal_register(p_grp text, p_name text, p_org text, p_room text, p_st date, p_en date, p_pw text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare new_id text := substr(md5(random()::text || clock_timestamp()::text), 1, 12);
begin
  if coalesce(char_length(p_pw), 0) < 4 then raise exception 'PW_SHORT'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'NAME_EMPTY'; end if;
  if exists (select 1 from cal_members where grp = p_grp and name = trim(p_name)) then raise exception 'NAME_TAKEN'; end if;
  insert into cal_members (grp, id, name, org, room, st, en, pw_hash)
  values (p_grp, new_id, trim(p_name), nullif(p_org, ''), nullif(p_room, ''), p_st, p_en, extensions.crypt(p_pw, extensions.gen_salt('bf')));
  return json_build_object('id', new_id, 'token', cal_new_session(p_grp, new_id));
end $$;

-- 비밀번호를 아직 안 정한 기존 사람은 처음 로그인할 때 입력한 비밀번호가 설정됩니다.
create or replace function cal_login(p_grp text, p_id text, p_pw text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare h text; found_member boolean;
begin
  select true, pw_hash into found_member, h from cal_members where grp = p_grp and id = p_id;
  if found_member is null then raise exception 'NO_MEMBER'; end if;
  if h is null then
    if coalesce(char_length(p_pw), 0) < 4 then raise exception 'PW_SHORT'; end if;
    update cal_members set pw_hash = extensions.crypt(p_pw, extensions.gen_salt('bf')) where grp = p_grp and id = p_id;
  elsif h <> extensions.crypt(coalesce(p_pw, ''), h) then
    perform pg_sleep(0.5);
    raise exception 'PW_WRONG';
  end if;
  return cal_new_session(p_grp, p_id);
end $$;

create or replace function cal_logout(p_grp text, p_token text) returns void
language sql security definer set search_path = public, extensions as $$
  delete from cal_sessions where token_hash = cal_hash(coalesce(p_token, '')) and grp = p_grp;
$$;

-- ---------- 본인 것만 고치기 ----------
create or replace function cal_save_member(p_grp text, p_token text, p_name text, p_org text, p_room text, p_st date, p_en date, p_new_pw text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  if coalesce(trim(p_name), '') = '' then raise exception 'NAME_EMPTY'; end if;
  if exists (select 1 from cal_members where grp = p_grp and name = trim(p_name) and id <> m) then raise exception 'NAME_TAKEN'; end if;
  update cal_members set name = trim(p_name), org = nullif(p_org, ''), room = nullif(p_room, ''), st = p_st, en = p_en, updated_at = now()
  where grp = p_grp and id = m;
  if coalesce(p_new_pw, '') <> '' then
    if char_length(p_new_pw) < 4 then raise exception 'PW_SHORT'; end if;
    update cal_members set pw_hash = extensions.crypt(p_new_pw, extensions.gen_salt('bf')) where grp = p_grp and id = m;
  end if;
end $$;

-- 일정 색 (#rrggbb, 비우면 사람 기본색)
alter table cal_events add column if not exists color text;
alter table cal_events drop constraint if exists cal_events_color_check;
alter table cal_events add constraint cal_events_color_check check (color is null or color ~ '^#[0-9a-fA-F]{6}$');

-- 나만 보기: 다른 사람(그리고 로그인 안 한 사람)에게는 아예 안 내보냄
alter table cal_events add column if not exists private boolean not null default false;
drop policy if exists "cal read" on cal_events;
create policy "cal read" on cal_events for select to anon, authenticated using (not private);

-- 내 '나만 보기' 일정은 로그인 확인 후 이 함수로만 가져옴
create or replace function cal_my_private(p_grp text, p_token text, p_start date, p_end date)
returns setof cal_events language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  return query select * from cal_events e where e.grp = p_grp and e.private and e.owner = m and e.date between p_start and p_end order by e.created_at;
end $$;

drop function if exists cal_add_event(text, text, date, text, text, text);
drop function if exists cal_add_event(text, text, date, text, text, text, text);
create or replace function cal_add_event(p_grp text, p_token text, p_date date, p_time text, p_text text, p_kind text, p_color text default null, p_private boolean default false)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  insert into cal_events (grp, date, time, text, kind, owner, color, private)
  values (p_grp, p_date, nullif(p_time, ''), p_text, p_kind, m, case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end, coalesce(p_private, false));
end $$;

drop function if exists cal_edit_event(text, text, uuid, text, text, text, text);
create or replace function cal_edit_event(p_grp text, p_token text, p_id uuid, p_time text, p_text text, p_kind text, p_color text, p_private boolean default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  update cal_events set time = nullif(p_time, ''), text = p_text, kind = p_kind,
    color = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
    private = coalesce(p_private, private)
  where id = p_id and grp = p_grp and owner = m;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

create or replace function cal_update_event(p_grp text, p_token text, p_id uuid, p_done boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  update cal_events set done = p_done where id = p_id and grp = p_grp and owner = m;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

create or replace function cal_delete_event(p_grp text, p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  delete from cal_events where id = p_id and grp = p_grp and owner = m;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

create or replace function cal_set_stay(p_grp text, p_token text, p_date date, p_stay text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  insert into cal_stays (grp, member, date, stay) values (p_grp, m, p_date, p_stay)
  on conflict (grp, member, date) do update set stay = excluded.stay;
end $$;

create or replace function cal_set_memo(p_grp text, p_token text, p_week date, p_goal text, p_memo text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  insert into cal_memos (grp, member, week, goal, memo) values (p_grp, m, p_week, p_goal, p_memo)
  on conflict (grp, member, week) do update set goal = excluded.goal, memo = excluded.memo;
end $$;

grant execute on function cal_register(text, text, text, text, date, date, text) to anon, authenticated;
grant execute on function cal_login(text, text, text) to anon, authenticated;
grant execute on function cal_logout(text, text) to anon, authenticated;
grant execute on function cal_save_member(text, text, text, text, text, date, date, text) to anon, authenticated;
grant execute on function cal_add_event(text, text, date, text, text, text, text, boolean) to anon, authenticated;
grant execute on function cal_my_private(text, text, date, date) to anon, authenticated;
grant execute on function cal_update_event(text, text, uuid, boolean) to anon, authenticated;
grant execute on function cal_edit_event(text, text, uuid, text, text, text, text, boolean) to anon, authenticated;
grant execute on function cal_delete_event(text, text, uuid) to anon, authenticated;
grant execute on function cal_set_stay(text, text, date, text) to anon, authenticated;
grant execute on function cal_set_memo(text, text, date, text, text) to anon, authenticated;

-- ===================== 로그인 없이 이름만 적고 일정 넣기 =====================
-- who: 누구 일정인지 (이름), anon_token_hash: 로그인 없이 만든 일정을 만든 기기에서만 고치기 위한 열쇠
alter table cal_events add column if not exists who text;
alter table cal_events add column if not exists anon_token_hash text;
alter table cal_events drop constraint if exists cal_events_who_check;
alter table cal_events add constraint cal_events_who_check check (who is null or char_length(who) <= 20);

-- 열쇠 열은 바깥에서 안 보이게: 볼 수 있는 열만 허용
revoke select on cal_events from anon, authenticated;
grant select (id, grp, date, time, text, kind, owner, done, created_at, color, private, who) on cal_events to anon, authenticated;

-- 로그인한 사람: 이름(who)도 함께 저장
drop function if exists cal_add_event(text, text, date, text, text, text, text, boolean);
create or replace function cal_add_event(p_grp text, p_token text, p_date date, p_time text, p_text text, p_kind text,
  p_color text default null, p_private boolean default false, p_who text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token); nm text;
begin
  select name into nm from cal_members where grp = p_grp and id = m;
  insert into cal_events (grp, date, time, text, kind, owner, color, private, who)
  values (p_grp, p_date, nullif(p_time, ''), p_text, p_kind, m, case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
          coalesce(p_private, false), case when p_kind in ('회중', '투표') then null else left(coalesce(nullif(trim(p_who), ''), nm), 20) end);
end $$;

drop function if exists cal_edit_event(text, text, uuid, text, text, text, text, boolean);
create or replace function cal_edit_event(p_grp text, p_token text, p_id uuid, p_time text, p_text text, p_kind text, p_color text,
  p_private boolean default null, p_who text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  update cal_events set time = nullif(p_time, ''), text = p_text, kind = p_kind,
    color = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
    private = coalesce(p_private, private),
    who = case when p_kind in ('회중', '투표') then null else coalesce(left(nullif(trim(p_who), ''), 20), who) end
  where id = p_id and grp = p_grp and owner = m;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

-- 로그인 없이: 이름만 적고 추가 → 열쇠를 돌려줌 (그 기기에 저장)
create or replace function cal_add_event_anon(p_grp text, p_who text, p_date date, p_time text, p_text text, p_kind text, p_color text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(extensions.gen_random_bytes(18), 'hex'); new_id uuid;
begin
  -- 주덕회중 일정은 이름 없이, 개인일정은 이름 필수
  if p_kind not in ('회중', '투표') and coalesce(trim(p_who), '') = '' then raise exception 'WHO_EMPTY'; end if;
  if coalesce(trim(p_text), '') = '' then raise exception 'TEXT_EMPTY'; end if;
  insert into cal_events (grp, date, time, text, kind, owner, color, private, who, anon_token_hash)
  values (p_grp, p_date, nullif(p_time, ''), left(p_text, 200), p_kind, '', case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
          false, case when p_kind in ('회중', '투표') then null else left(trim(p_who), 20) end, cal_hash(t))
  returning id into new_id;
  return json_build_object('id', new_id, 'token', t);
end $$;

create or replace function cal_edit_event_anon(p_grp text, p_id uuid, p_key text, p_who text, p_date date, p_time text, p_text text, p_kind text, p_color text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_kind not in ('회중', '투표') and coalesce(trim(p_who), '') = '' then raise exception 'WHO_EMPTY'; end if;
  update cal_events set who = case when p_kind in ('회중', '투표') then null else left(trim(p_who), 20) end, date = p_date, time = nullif(p_time, ''),
    text = left(p_text, 200), kind = p_kind, color = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end
  where id = p_id and grp = p_grp and anon_token_hash is not null and anon_token_hash = cal_hash(coalesce(p_key, ''));
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

create or replace function cal_delete_event_anon(p_grp text, p_id uuid, p_key text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  delete from cal_events where id = p_id and grp = p_grp and anon_token_hash is not null and anon_token_hash = cal_hash(coalesce(p_key, ''));
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

grant execute on function cal_add_event(text, text, date, text, text, text, text, boolean, text) to anon, authenticated;
grant execute on function cal_edit_event(text, text, uuid, text, text, text, text, boolean, text) to anon, authenticated;
grant execute on function cal_add_event_anon(text, text, date, text, text, text, text) to anon, authenticated;
grant execute on function cal_edit_event_anon(text, uuid, text, text, date, text, text, text, text) to anon, authenticated;
grant execute on function cal_delete_event_anon(text, uuid, text) to anon, authenticated;

-- ===================== 투표 (참가 / 불참) =====================
create table if not exists cal_votes (
  event_id uuid not null references cal_events(id) on delete cascade,
  grp text not null,
  voter text not null check (char_length(voter) between 1 and 20),
  choice text not null check (choice in ('yes', 'no')),
  member text,
  key_hash text,
  updated_at timestamptz not null default now(),
  primary key (event_id, voter)
);
alter table cal_votes enable row level security;
drop policy if exists "cal read" on cal_votes;
create policy "cal read" on cal_votes for select to anon, authenticated using (true);
revoke all on cal_votes from anon, authenticated;
grant select (event_id, grp, voter, choice, updated_at) on cal_votes to anon, authenticated;  -- 열쇠는 안 보임

-- 투표하기: 로그인했으면 내 이름으로, 아니면 이름 + 이 기기의 열쇠로.
-- 같은 이름의 투표는 그 기기(열쇠)나 그 이름으로 로그인한 사람만 바꿀 수 있음. p_choice = 'cancel' 이면 취소
create or replace function cal_vote(p_grp text, p_event uuid, p_voter text, p_choice text, p_key text, p_token text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text; v text; r cal_votes%rowtype;
begin
  if not exists (select 1 from cal_events where id = p_event and grp = p_grp and kind = '투표') then raise exception 'NO_VOTE'; end if;
  if coalesce(p_token, '') <> '' then
    select member into m from cal_sessions where token_hash = cal_hash(p_token) and grp = p_grp;
  end if;
  if m is not null then select name into v from cal_members where grp = p_grp and id = m;
  else v := left(trim(coalesce(p_voter, '')), 20); end if;
  if coalesce(v, '') = '' then raise exception 'WHO_EMPTY'; end if;
  if m is null and coalesce(p_key, '') = '' then raise exception 'NOT_OWNER'; end if;
  select * into r from cal_votes where event_id = p_event and voter = v;
  if found and m is null and (r.key_hash is null or r.key_hash <> cal_hash(p_key)) then raise exception 'VOTE_TAKEN'; end if;
  if p_choice = 'cancel' then delete from cal_votes where event_id = p_event and voter = v; return; end if;
  if p_choice not in ('yes', 'no') then raise exception 'BAD_CHOICE'; end if;
  insert into cal_votes (event_id, grp, voter, choice, member, key_hash, updated_at)
  values (p_event, p_grp, v, p_choice, m, case when coalesce(p_key, '') <> '' then cal_hash(p_key) end, now())
  on conflict (event_id, voter) do update set choice = excluded.choice, updated_at = now(),
    member = coalesce(excluded.member, cal_votes.member), key_hash = coalesce(cal_votes.key_hash, excluded.key_hash);
end $$;
grant execute on function cal_vote(text, uuid, text, text, text, text) to anon, authenticated;

-- ===================== 매주 일요일 '회중후대' 투표 자동 만들기 =====================
alter table cal_events add column if not exists auto text;
create unique index if not exists cal_events_auto_uniq on cal_events (grp, date, auto) where auto is not null;
revoke select on cal_events from anon, authenticated;
grant select (id, grp, date, time, text, kind, owner, done, created_at, color, private, who, auto) on cal_events to anon, authenticated;

-- 보는 기간의 일요일마다 하나씩 (이미 있으면 그대로). 지난 일주일 전부터, 최대 200일까지만
create or replace function cal_ensure_sundays(p_grp text, p_start date, p_end date)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s date := greatest(p_start, current_date - 7); e date := least(p_end, greatest(p_start, current_date - 7) + 200);
begin
  if s > e then return; end if;
  insert into cal_events (grp, date, text, kind, owner, private, auto)
  select p_grp, d::date, '회중후대', '투표', '', false, 'sun-hosp'
  from generate_series(s, e, interval '1 day') d
  where extract(dow from d) = 0
  on conflict do nothing;
end $$;
grant execute on function cal_ensure_sundays(text, date, date) to anon, authenticated;

-- ===================== 불참 이유 =====================
alter table cal_votes add column if not exists reason text;
alter table cal_votes drop constraint if exists cal_votes_reason_check;
alter table cal_votes add constraint cal_votes_reason_check check (reason is null or char_length(reason) <= 100);
grant select (event_id, grp, voter, choice, updated_at, reason) on cal_votes to anon, authenticated;

drop function if exists cal_vote(text, uuid, text, text, text, text);
create or replace function cal_vote(p_grp text, p_event uuid, p_voter text, p_choice text, p_key text, p_token text default null, p_reason text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text; v text; r cal_votes%rowtype; rs text := case when p_choice = 'no' then nullif(left(trim(coalesce(p_reason, '')), 100), '') end;
begin
  if not exists (select 1 from cal_events where id = p_event and grp = p_grp and kind = '투표') then raise exception 'NO_VOTE'; end if;
  if coalesce(p_token, '') <> '' then
    select member into m from cal_sessions where token_hash = cal_hash(p_token) and grp = p_grp;
  end if;
  if m is not null then select name into v from cal_members where grp = p_grp and id = m;
  else v := left(trim(coalesce(p_voter, '')), 20); end if;
  if coalesce(v, '') = '' then raise exception 'WHO_EMPTY'; end if;
  if m is null and coalesce(p_key, '') = '' then raise exception 'NOT_OWNER'; end if;
  select * into r from cal_votes where event_id = p_event and voter = v;
  if found and m is null and (r.key_hash is null or r.key_hash <> cal_hash(p_key)) then raise exception 'VOTE_TAKEN'; end if;
  if p_choice = 'cancel' then delete from cal_votes where event_id = p_event and voter = v; return; end if;
  if p_choice not in ('yes', 'no') then raise exception 'BAD_CHOICE'; end if;
  insert into cal_votes (event_id, grp, voter, choice, member, key_hash, reason, updated_at)
  values (p_event, p_grp, v, p_choice, m, case when coalesce(p_key, '') <> '' then cal_hash(p_key) end, rs, now())
  on conflict (event_id, voter) do update set choice = excluded.choice, reason = excluded.reason, updated_at = now(),
    member = coalesce(excluded.member, cal_votes.member), key_hash = coalesce(cal_votes.key_hash, excluded.key_hash);
end $$;
grant execute on function cal_vote(text, uuid, text, text, text, text, text) to anon, authenticated;

-- ===================== 투표 두 가지: 회중투표('투표') · 축구투표('축구투표') =====================
create or replace function cal_add_event_anon(p_grp text, p_who text, p_date date, p_time text, p_text text, p_kind text, p_color text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(extensions.gen_random_bytes(18), 'hex'); new_id uuid;
begin
  if p_kind not in ('회중', '투표', '축구투표', '60기') and coalesce(trim(p_who), '') = '' then raise exception 'WHO_EMPTY'; end if;
  if coalesce(trim(p_text), '') = '' then raise exception 'TEXT_EMPTY'; end if;
  insert into cal_events (grp, date, time, text, kind, owner, color, private, who, anon_token_hash)
  values (p_grp, p_date, nullif(p_time, ''), left(p_text, 200), p_kind, '', case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
          false, case when p_kind in ('회중', '투표', '축구투표', '60기') then null else left(trim(p_who), 20) end, cal_hash(t))
  returning id into new_id;
  return json_build_object('id', new_id, 'token', t);
end $$;

create or replace function cal_edit_event_anon(p_grp text, p_id uuid, p_key text, p_who text, p_date date, p_time text, p_text text, p_kind text, p_color text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_kind not in ('회중', '투표', '축구투표', '60기') and coalesce(trim(p_who), '') = '' then raise exception 'WHO_EMPTY'; end if;
  update cal_events set who = case when p_kind in ('회중', '투표', '축구투표', '60기') then null else left(trim(p_who), 20) end, date = p_date,
    time = nullif(p_time, ''), text = left(p_text, 200), kind = p_kind, color = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end
  where id = p_id and grp = p_grp and anon_token_hash is not null and anon_token_hash = cal_hash(coalesce(p_key, ''));
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

create or replace function cal_add_event(p_grp text, p_token text, p_date date, p_time text, p_text text, p_kind text,
  p_color text default null, p_private boolean default false, p_who text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token); nm text;
begin
  select name into nm from cal_members where grp = p_grp and id = m;
  insert into cal_events (grp, date, time, text, kind, owner, color, private, who)
  values (p_grp, p_date, nullif(p_time, ''), p_text, p_kind, m, case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
          coalesce(p_private, false), case when p_kind in ('회중', '투표', '축구투표', '60기') then null else left(coalesce(nullif(trim(p_who), ''), nm), 20) end);
end $$;

create or replace function cal_edit_event(p_grp text, p_token text, p_id uuid, p_time text, p_text text, p_kind text, p_color text,
  p_private boolean default null, p_who text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  update cal_events set time = nullif(p_time, ''), text = p_text, kind = p_kind,
    color = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
    private = coalesce(p_private, private),
    who = case when p_kind in ('회중', '투표', '축구투표', '60기') then null else coalesce(left(nullif(trim(p_who), ''), 20), who) end
  where id = p_id and grp = p_grp and owner = m and auto is null;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

create or replace function cal_vote(p_grp text, p_event uuid, p_voter text, p_choice text, p_key text, p_token text default null, p_reason text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text; v text; r cal_votes%rowtype; rs text := case when p_choice = 'no' then nullif(left(trim(coalesce(p_reason, '')), 100), '') end;
begin
  if not exists (select 1 from cal_events where id = p_event and grp = p_grp and kind in ('투표', '축구투표')) then raise exception 'NO_VOTE'; end if;
  if coalesce(p_token, '') <> '' then
    select member into m from cal_sessions where token_hash = cal_hash(p_token) and grp = p_grp;
  end if;
  if m is not null then select name into v from cal_members where grp = p_grp and id = m;
  else v := left(trim(coalesce(p_voter, '')), 20); end if;
  if coalesce(v, '') = '' then raise exception 'WHO_EMPTY'; end if;
  if m is null and coalesce(p_key, '') = '' then raise exception 'NOT_OWNER'; end if;
  select * into r from cal_votes where event_id = p_event and voter = v;
  if found and m is null and (r.key_hash is null or r.key_hash <> cal_hash(p_key)) then raise exception 'VOTE_TAKEN'; end if;
  if p_choice = 'cancel' then delete from cal_votes where event_id = p_event and voter = v; return; end if;
  if p_choice not in ('yes', 'no') then raise exception 'BAD_CHOICE'; end if;
  insert into cal_votes (event_id, grp, voter, choice, member, key_hash, reason, updated_at)
  values (p_event, p_grp, v, p_choice, m, case when coalesce(p_key, '') <> '' then cal_hash(p_key) end, rs, now())
  on conflict (event_id, voter) do update set choice = excluded.choice, reason = excluded.reason, updated_at = now(),
    member = coalesce(excluded.member, cal_votes.member), key_hash = coalesce(cal_votes.key_hash, excluded.key_hash);
end $$;

-- 서버 기능 버전 (화면이 서버 설정이 최신인지 확인할 때 씀)
create or replace function cal_version() returns int language sql stable as $$ select 5 $$;
grant execute on function cal_version() to anon, authenticated;

-- ===================== 누구나 수정·삭제 =====================
-- '나만 보기' 일정과 매주 일요일 자동 투표만 빼고, 누구나 고치고 지울 수 있음
create or replace function cal_edit_event_any(p_grp text, p_id uuid, p_who text, p_date date, p_time text, p_text text, p_kind text, p_color text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_kind not in ('회중', '투표', '축구투표', '60기') and coalesce(trim(p_who), '') = '' then raise exception 'WHO_EMPTY'; end if;
  if coalesce(trim(p_text), '') = '' then raise exception 'TEXT_EMPTY'; end if;
  update cal_events set who = case when p_kind in ('회중', '투표', '축구투표', '60기') then null else left(trim(p_who), 20) end,
    date = p_date, time = nullif(p_time, ''), text = left(p_text, 200), kind = p_kind,
    color = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end
  where id = p_id and grp = p_grp and not private and auto is null;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

create or replace function cal_delete_event_any(p_grp text, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  delete from cal_events where id = p_id and grp = p_grp and not private and auto is null;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

grant execute on function cal_edit_event_any(text, uuid, text, date, text, text, text, text) to anon, authenticated;
grant execute on function cal_delete_event_any(text, uuid) to anon, authenticated;
create or replace function cal_version() returns int language sql stable as $$ select 6 $$;

-- ===================== 여러 날 일정 (종료일) =====================
alter table cal_events add column if not exists end_date date;
alter table cal_events drop constraint if exists cal_events_end_check;
alter table cal_events add constraint cal_events_end_check check (end_date is null or (end_date >= date and end_date - date <= 366));
create index if not exists cal_events_grp_end on cal_events (grp, end_date);
revoke select on cal_events from anon, authenticated;
grant select (id, grp, date, time, text, kind, owner, done, created_at, color, private, who, auto, end_date) on cal_events to anon, authenticated;

-- 종료일: 시작일과 같거나 없으면 하루짜리, 투표는 하루짜리만
create or replace function cal_end(p_date date, p_end date, p_kind text) returns date language sql immutable as $$
  select case when p_kind in ('투표', '축구투표') or p_end is null or p_end <= p_date then null
              when p_end - p_date > 366 then p_date + 366 else p_end end
$$;

drop function if exists cal_add_event_anon(text, text, date, text, text, text, text);
create or replace function cal_add_event_anon(p_grp text, p_who text, p_date date, p_time text, p_text text, p_kind text, p_color text default null, p_end date default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(extensions.gen_random_bytes(18), 'hex'); new_id uuid;
begin
  if p_kind not in ('회중', '투표', '축구투표', '60기') and coalesce(trim(p_who), '') = '' then raise exception 'WHO_EMPTY'; end if;
  if coalesce(trim(p_text), '') = '' then raise exception 'TEXT_EMPTY'; end if;
  insert into cal_events (grp, date, end_date, time, text, kind, owner, color, private, who, anon_token_hash)
  values (p_grp, p_date, cal_end(p_date, p_end, p_kind), nullif(p_time, ''), left(p_text, 200), p_kind, '', case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
          false, case when p_kind in ('회중', '투표', '축구투표', '60기') then null else left(trim(p_who), 20) end, cal_hash(t))
  returning id into new_id;
  return json_build_object('id', new_id, 'token', t);
end $$;

drop function if exists cal_edit_event_any(text, uuid, text, date, text, text, text, text);
create or replace function cal_edit_event_any(p_grp text, p_id uuid, p_who text, p_date date, p_time text, p_text text, p_kind text, p_color text, p_end date default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_kind not in ('회중', '투표', '축구투표', '60기') and coalesce(trim(p_who), '') = '' then raise exception 'WHO_EMPTY'; end if;
  if coalesce(trim(p_text), '') = '' then raise exception 'TEXT_EMPTY'; end if;
  update cal_events set who = case when p_kind in ('회중', '투표', '축구투표', '60기') then null else left(trim(p_who), 20) end,
    date = p_date, end_date = cal_end(p_date, p_end, p_kind), time = nullif(p_time, ''), text = left(p_text, 200), kind = p_kind,
    color = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end
  where id = p_id and grp = p_grp and not private and auto is null;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

drop function if exists cal_add_event(text, text, date, text, text, text, text, boolean, text);
create or replace function cal_add_event(p_grp text, p_token text, p_date date, p_time text, p_text text, p_kind text,
  p_color text default null, p_private boolean default false, p_who text default null, p_end date default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token); nm text;
begin
  select name into nm from cal_members where grp = p_grp and id = m;
  insert into cal_events (grp, date, end_date, time, text, kind, owner, color, private, who)
  values (p_grp, p_date, cal_end(p_date, p_end, p_kind), nullif(p_time, ''), p_text, p_kind, m, case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
          coalesce(p_private, false), case when p_kind in ('회중', '투표', '축구투표', '60기') then null else left(coalesce(nullif(trim(p_who), ''), nm), 20) end);
end $$;

drop function if exists cal_edit_event(text, text, uuid, text, text, text, text, boolean, text);
create or replace function cal_edit_event(p_grp text, p_token text, p_id uuid, p_time text, p_text text, p_kind text, p_color text,
  p_private boolean default null, p_who text default null, p_end date default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  update cal_events set time = nullif(p_time, ''), text = p_text, kind = p_kind,
    end_date = cal_end(date, p_end, p_kind),
    color = case when p_color ~ '^#[0-9a-fA-F]{6}$' then p_color end,
    private = coalesce(p_private, private),
    who = case when p_kind in ('회중', '투표', '축구투표', '60기') then null else coalesce(left(nullif(trim(p_who), ''), 20), who) end
  where id = p_id and grp = p_grp and owner = m and auto is null;
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

-- 내 '나만 보기' 일정: 기간이 겹치는 것까지
create or replace function cal_my_private(p_grp text, p_token text, p_start date, p_end date)
returns setof cal_events language plpgsql security definer set search_path = public, extensions as $$
declare m text := cal_auth(p_grp, p_token);
begin
  return query select * from cal_events e where e.grp = p_grp and e.private and e.owner = m
    and e.date <= p_end and coalesce(e.end_date, e.date) >= p_start order by e.created_at;
end $$;

grant execute on function cal_add_event_anon(text, text, date, text, text, text, text, date) to anon, authenticated;
grant execute on function cal_edit_event_any(text, uuid, text, date, text, text, text, text, date) to anon, authenticated;
grant execute on function cal_add_event(text, text, date, text, text, text, text, boolean, text, date) to anon, authenticated;
grant execute on function cal_edit_event(text, text, uuid, text, text, text, text, boolean, text, date) to anon, authenticated;
create or replace function cal_version() returns int language sql stable as $$ select 8 $$;

-- ===================== 큰 행사 날에는 회중후대 투표 없애기 =====================
-- 지역대회·지대·순대·순회대회·기념식·KMS·왕국전도학교·파모(파.모)·파이오니아모임·순회방문(순방) 같은 일정이 걸린 일요일에는 '회중후대'를 만들지 않고, 이미 있으면 지움
create or replace function cal_is_big(t text) returns boolean language sql immutable as $$
  select coalesce(t, '') ~* '(지역\s*대회|지대|순대|순회\s*대회|기념식|kms|왕국\s*전도\s*학교|파\.?\s*모|파이오니아\s*모임|순회\s*방문|순방)'
$$;

create or replace function cal_clear_hosp() returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  if new.auto is null and cal_is_big(new.text) then
    delete from cal_events where grp = new.grp and auto = 'sun-hosp' and date between new.date and coalesce(new.end_date, new.date);
  end if;
  return null;
end $$;
drop trigger if exists cal_clear_hosp_trg on cal_events;
create trigger cal_clear_hosp_trg after insert or update of text, date, end_date on cal_events
  for each row execute function cal_clear_hosp();

create or replace function cal_ensure_sundays(p_grp text, p_start date, p_end date)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s date := greatest(p_start, current_date - 7); e date := least(p_end, greatest(p_start, current_date - 7) + 200);
begin
  if s > e then return; end if;
  insert into cal_events (grp, date, text, kind, owner, private, auto)
  select p_grp, d::date, '회중후대', '투표', '', false, 'sun-hosp'
  from generate_series(s, e, interval '1 day') d
  where extract(dow from d) = 0
    and not exists (select 1 from cal_events b where b.grp = p_grp and b.auto is null and cal_is_big(b.text)
                    and d::date between b.date and coalesce(b.end_date, b.date))
  on conflict do nothing;
end $$;

-- 지금 있는 것도 한 번 정리
delete from cal_events h where h.auto = 'sun-hosp'
  and exists (select 1 from cal_events b where b.grp = h.grp and b.auto is null and cal_is_big(b.text)
              and h.date between b.date and coalesce(b.end_date, b.date));

create or replace function cal_version() returns int language sql stable as $$ select 11 $$;

-- ===================== 댓글 =====================
create table if not exists cal_comments (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references cal_events(id) on delete cascade,
  grp text not null,
  who text not null check (char_length(who) between 1 and 20),
  body text not null check (char_length(body) between 1 and 300),
  key_hash text,
  created_at timestamptz not null default now()
);
create index if not exists cal_comments_event on cal_comments (grp, event_id, created_at);
alter table cal_comments enable row level security;
drop policy if exists "cal read" on cal_comments;
-- '나만 보기' 일정의 댓글은 다른 사람에게 안 보이게 (일정이 보이는 경우에만)
create policy "cal read" on cal_comments for select to anon, authenticated
  using (exists (select 1 from cal_events e where e.id = event_id));
revoke all on cal_comments from anon, authenticated;
grant select (id, event_id, grp, who, body, created_at) on cal_comments to anon, authenticated;  -- 열쇠는 안 보임

create or replace function cal_add_comment(p_grp text, p_event uuid, p_who text, p_body text, p_key text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare new_id uuid;
begin
  if not exists (select 1 from cal_events where id = p_event and grp = p_grp) then raise exception 'NO_EVENT'; end if;
  if coalesce(trim(p_who), '') = '' then raise exception 'WHO_EMPTY'; end if;
  if coalesce(trim(p_body), '') = '' then raise exception 'TEXT_EMPTY'; end if;
  insert into cal_comments (event_id, grp, who, body, key_hash)
  values (p_event, p_grp, left(trim(p_who), 20), left(trim(p_body), 300), case when coalesce(p_key, '') <> '' then cal_hash(p_key) end)
  returning id into new_id;
  return new_id;
end $$;

-- 댓글은 쓴 기기(열쇠)에서만 지울 수 있음
create or replace function cal_delete_comment(p_grp text, p_id uuid, p_key text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  delete from cal_comments where id = p_id and grp = p_grp and key_hash is not null and key_hash = cal_hash(coalesce(p_key, ''));
  if not found then raise exception 'NOT_OWNER'; end if;
end $$;

grant execute on function cal_add_comment(text, uuid, text, text, text) to anon, authenticated;
grant execute on function cal_delete_comment(text, uuid, text) to anon, authenticated;
create or replace function cal_version() returns int language sql stable as $$ select 12 $$;

notify pgrst, 'reload schema';
