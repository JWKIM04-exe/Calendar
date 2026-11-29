-- 한 그룹의 일정을 다른 그룹으로 한 번 복사합니다.
-- 기본 주소(default) → 충주맨60기 (?g=충주맨60기)
-- Supabase 대시보드 → SQL Editor 에 전체를 붙여넣고 Run.
-- 여러 번 실행해도 같은 일정은 두 번 들어가지 않습니다.

do $$
declare
  src text := 'default';       -- 복사할 원래 그룹
  dst text := '충주맨60기';     -- 복사해 넣을 그룹
  n_mem int; n_ev int; n_vote int;
begin
  -- 1) 사람: 같은 이름이 이미 있으면 건너뜀 (비밀번호도 같이 복사 → 같은 비밀번호로 로그인)
  insert into cal_members (grp, id, name, org, room, st, en, pw_hash, updated_at)
  select dst, m.id, m.name, m.org, m.room, m.st, m.en, m.pw_hash, now()
  from cal_members m
  where m.grp = src
    and not exists (select 1 from cal_members t where t.grp = dst and (t.id = m.id or t.name = m.name));
  get diagnostics n_mem = row_count;

  -- 원래 그룹 사람 id → 새 그룹 사람 id (이름으로 짝지음)
  create temp table _who on commit drop as
    select s.id as old_id, t.id as new_id from cal_members s join cal_members t on t.grp = dst and t.name = s.name where s.grp = src;

  -- 2) 일정: 예전 id → 새 id 대응표
  create temp table _map (old_id uuid primary key, new_id uuid) on commit drop;

  -- 매주 일요일 자동 투표는 새 그룹에 이미 있으면 그것과 짝지음
  insert into cal_events (grp, date, text, kind, owner, private, auto)
  select dst, e.date, e.text, e.kind, '', false, e.auto from cal_events e where e.grp = src and e.auto is not null
  on conflict do nothing;
  insert into _map
  select e.id, t.id from cal_events e join cal_events t on t.grp = dst and t.auto = e.auto and t.date = e.date
  where e.grp = src and e.auto is not null;

  -- 나머지 일정: 새 그룹에 똑같은 일정(날짜·시간·내용·분류·이름)이 이미 있으면 건너뜀
  create temp table _ev on commit drop as
    select e.*, gen_random_uuid() as nid from cal_events e
    where e.grp = src and e.auto is null
      and not exists (
        select 1 from cal_events t where t.grp = dst and t.auto is null and t.date = e.date
          and coalesce(t.time, '') = coalesce(e.time, '') and t.text = e.text and t.kind is not distinct from e.kind
          and coalesce(t.who, '') = coalesce(e.who, ''));
  insert into cal_events (id, grp, date, end_date, time, text, kind, owner, done, created_at, color, private, who, anon_token_hash)
  select x.nid, dst, x.date, x.end_date, x.time, x.text, x.kind, coalesce(w.new_id, x.owner), x.done, x.created_at, x.color, x.private, x.who, x.anon_token_hash
  from _ev x left join _who w on w.old_id = x.owner;
  get diagnostics n_ev = row_count;
  insert into _map select id, nid from _ev;

  -- 3) 투표 (참가·불참·이유)
  insert into cal_votes (event_id, grp, voter, choice, member, key_hash, reason, updated_at)
  select m.new_id, dst, v.voter, v.choice, coalesce(w.new_id, v.member), v.key_hash, v.reason, v.updated_at
  from cal_votes v join _map m on m.old_id = v.event_id left join _who w on w.old_id = v.member
  where v.grp = src
  on conflict (event_id, voter) do nothing;
  get diagnostics n_vote = row_count;

  -- 4) 예전 기능의 거주 형태·주간 메모도 같이
  insert into cal_stays (grp, member, date, stay)
  select dst, coalesce(w.new_id, s.member), s.date, s.stay from cal_stays s left join _who w on w.old_id = s.member where s.grp = src
  on conflict do nothing;
  insert into cal_memos (grp, member, week, goal, memo)
  select dst, coalesce(w.new_id, s.member), s.week, s.goal, s.memo from cal_memos s left join _who w on w.old_id = s.member where s.grp = src
  on conflict do nothing;

  raise notice '복사 끝: 사람 %명, 일정 %개, 투표 %개', n_mem, n_ev, n_vote;
end $$;
