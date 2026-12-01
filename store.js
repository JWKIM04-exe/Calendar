// 저장소: Supabase(공유) 또는 로컬(이 브라우저만)
let group = 'default', banner = () => {}, lsGet = () => null, lsSet = () => {}, getMe = () => null;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export function setup(ctx) { ({ group, banner, lsGet, lsSet, getMe } = ctx); }

export const ERR = {
  SESSION_INVALID: '로그인이 풀렸어요. 다시 로그인해 주세요.',
  PW_WRONG: '비밀번호가 틀렸어요.',
  PW_SHORT: '비밀번호는 4자 이상으로 정해 주세요.',
  NAME_TAKEN: '이미 등록된 이름이에요. 목록에서 이름을 골라 로그인하세요.',
  NAME_EMPTY: '이름을 입력해 주세요.',
  NOT_OWNER: '본인 일정만 고칠 수 있어요.',
  NO_MEMBER: '등록된 사람이 아니에요.',
  WHO_EMPTY: '누구 일정인지 이름을 적어 주세요.',
  TEXT_EMPTY: '내용을 적어 주세요.',
  VOTE_TAKEN: '그 이름으로 다른 기기에서 이미 투표했어요. 그 기기에서 바꾸거나, 그 이름으로 로그인해서 바꿀 수 있어요.',
  NO_VOTE: '투표를 찾을 수 없어요.',
  BAD_CHOICE: '참가나 불참을 골라 주세요.',
  NO_EVENT: '일정을 찾을 수 없어요.',
};
export const err = code => Object.assign(new Error(ERR[code] || code), { code });

/* ---------- 저장소: Supabase ---------- */
export async function supabaseStore(url, key) {
  const sb = async (path, opts = {}) => {
    const res = await fetch(url + '/rest/v1/' + path, { ...opts,
      headers: { apikey: key, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (!res.ok) {
      const t = await res.text();
      let j = {}; try { j = JSON.parse(t); } catch {}
      if (ERR[j.message]) throw err(j.message);
      if (j.code === 'PGRST202' || res.status === 404 || /cal_/.test(t) && /exist|schema cache/.test(t))
        throw new Error('서버 설정이 아직 안 됐어요. supabase.sql 전체를 SQL Editor에서 실행해 주세요.');
      throw new Error(`서버 오류 (${res.status}) ${t.slice(0, 160)}`);
    }
    const t = await res.text(); return t ? JSON.parse(t) : null;
  };
  const G = 'grp=eq.' + encodeURIComponent(group);
  let token = null;
  const rpc = (fn, args) => sb('rpc/' + fn, { method: 'POST', body: JSON.stringify({ p_grp: group, ...args }) });
  // 내 '나만 보기' 일정 (로그인했을 때만, 서버가 본인 확인 후 내줌)
  const myPrivate = (start, end) => token
    ? rpc('cal_my_private', { p_token: token, p_start: start, p_end: end }).then(r => (r || []).map(({ grp, created_at, anon_token_hash, ...e }) => e)).catch(() => [])
    : Promise.resolve([]);
  // 주기적으로 새로고침 (10초) + 창으로 돌아올 때 + 내가 저장한 직후
  const watchers = new Set();
  const refreshAll = () => watchers.forEach(f => f());
  setInterval(() => { if (!document.hidden) refreshAll(); }, 10000);
  addEventListener('focus', refreshAll);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });
  const watch = (load, cb) => {
    let alive = true, busy = false;
    const f = async () => {
      if (busy || !alive) return; busy = true;
      try { const v = await load(); if (alive) { cb(v); banner(''); } }
      catch (e) { banner(e.message, true); }
      busy = false;
    };
    watchers.add(f); f();
    return () => { alive = false; watchers.delete(f); };
  };
  const after = p => p.then(r => { refreshAll(); return r; });
  await sb(`cal_members?${G}&select=id&limit=1`); // 연결·테이블 확인
  return {
    mode: 'supabase',
    refresh: refreshAll,
    watchMembers: cb => watch(() => sb(`cal_members?${G}&select=id,name,org,room,st,en`), cb),
    setToken: t => { token = t; },
    register: m => after(rpc('cal_register', { p_name: m.name, p_org: m.org, p_room: m.room, p_st: m.st || null, p_en: m.en || null, p_pw: m.pw })),
    login: (id, pw) => rpc('cal_login', { p_id: id, p_pw: pw }),
    logout: () => rpc('cal_logout', { p_token: token }).catch(() => {}),
    saveMember: m => after(rpc('cal_save_member', { p_token: token, p_name: m.name, p_org: m.org, p_room: m.room, p_st: m.st || null, p_en: m.en || null, p_new_pw: m.newPw || null })),
    watchWeek: (start, end, cb) => watch(async () => {
      const [pub, priv, stays, memos] = await Promise.all([
        sb(`cal_events?${G}&date=lte.${end}&or=(end_date.gte.${start},and(end_date.is.null,date.gte.${start}))&select=id,date,end_date,time,text,kind,owner,done,color,private,who,auto&order=created_at`),
        myPrivate(start, end),
        sb(`cal_stays?${G}&date=gte.${start}&date=lte.${end}&select=member,date,stay`),
        sb(`cal_memos?${G}&week=gte.${start}&week=lte.${end}&select=member,week,goal,memo`),
      ]);
      const events = [...pub, ...priv];
      const ids = events.filter(e => e.kind === '투표' || e.kind === '축구투표').map(e => e.id);
      // 투표·댓글은 한꺼번에 (댓글은 주소가 너무 길지 않게 나눠서)
      const all = events.map(e => e.id), parts = [];
      for (let i = 0; i < all.length; i += 60) parts.push(all.slice(i, i + 60));
      const vparts = [];
      for (let i = 0; i < ids.length; i += 60) vparts.push(ids.slice(i, i + 60));
      const [vs, cms] = await Promise.all([
        Promise.all(vparts.map(part => sb(`cal_votes?${G}&event_id=in.(${part.join(',')})&select=event_id,voter,choice,reason&order=updated_at`))),
        Promise.all(parts.map(part => sb(`cal_comments?${G}&event_id=in.(${part.join(',')})&select=id,event_id,who,body,created_at&order=created_at`).catch(() => []))),
      ]);
      return { events, stays, memos, votes: vs.flat(), comments: cms.flat() };
    }, cb),
    vote: (eventId, voter, choice, key, reason) => after(rpc('cal_vote', { p_event: eventId, p_voter: voter, p_choice: choice, p_key: key, p_token: token, p_reason: reason || null })),
    addComment: (eventId, who, body, key) => after(rpc('cal_add_comment', { p_event: eventId, p_who: who, p_body: body, p_key: key })),
    deleteComment: (id, key) => after(rpc('cal_delete_comment', { p_id: id, p_key: key })),
    ensureSundays: (start, end) => rpc('cal_ensure_sundays', { p_start: start, p_end: end }).then(() => refreshAll())
      .catch(() => banner('매주 일요일 회중후대 투표를 만들려면 Supabase SQL Editor에서 supabase.sql 전체를 다시 실행해 주세요.', true)),
    version: () => sb('rpc/cal_version', { method: 'POST', body: '{}' }).catch(() => 0),
    addEvent: e => after(rpc('cal_add_event', { p_token: token, p_date: e.date, p_time: e.time || null, p_text: e.text, p_kind: e.kind, p_color: e.color || null, p_private: !!e.private, p_who: e.who || null, p_end: e.end || null })),
    updateEvent: (id, p) => after(rpc('cal_update_event', { p_token: token, p_id: id, p_done: !!p.done })),
    deleteEvent: id => after(rpc('cal_delete_event', { p_token: token, p_id: id })),
    addEventAnon: e => after(rpc('cal_add_event_anon', { p_who: e.who, p_date: e.date, p_time: e.time || null, p_text: e.text, p_kind: e.kind, p_color: e.color || null, p_end: e.end || null })),
    editEventAnon: (id, key, e) => after(rpc('cal_edit_event_anon', { p_id: id, p_key: key, p_who: e.who, p_date: e.date, p_time: e.time || null, p_text: e.text, p_kind: e.kind, p_color: e.color || null })),
    deleteEventAnon: (id, key) => after(rpc('cal_delete_event_anon', { p_id: id, p_key: key })),
    editEventAny: (id, e) => after(rpc('cal_edit_event_any', { p_id: id, p_who: e.who || '', p_date: e.date, p_time: e.time || null, p_text: e.text, p_kind: e.kind, p_color: e.color || null, p_end: e.end || null })),
    deleteEventAny: id => after(rpc('cal_delete_event_any', { p_id: id })),
    editEvent: (id, e) => after(rpc('cal_edit_event', { p_token: token, p_id: id, p_time: e.time || null, p_text: e.text, p_kind: e.kind, p_color: e.color || null, p_private: !!e.private, p_who: e.who || null, p_end: e.end || null })),
    setStay: (member, date, stay) => after(rpc('cal_set_stay', { p_token: token, p_date: date, p_stay: stay })),
    setMemo: (member, week, data) => after(rpc('cal_set_memo', { p_token: token, p_week: week, p_goal: data.goal, p_memo: data.memo })),
    loadRange: async (start, end) => {
      const [pub, priv, stays] = await Promise.all([
        sb(`cal_events?${G}&date=lte.${end}&or=(end_date.gte.${start},and(end_date.is.null,date.gte.${start}))&select=id,date,end_date,time,text,kind,owner,done,color,private,who,auto&order=created_at`),
        myPrivate(start, end),
        sb(`cal_stays?${G}&date=gte.${start}&date=lte.${end}&select=member,date,stay`),
      ]);
      return { events: [...pub, ...priv], stays };
    },
  };
}

/* ---------- 저장소: 로컬(설정 전 미리보기) ---------- */
async function sha(t) {
  try { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('daechae:' + t)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
  catch { return 'p:' + t; }
}
// 큰 행사(지역대회·지대·순대·순회대회·기념식·KMS·왕국전도학교·파모·파이오니아모임·순회방문·순방) 날에는 회중후대를 두지 않음
const BIG = /(지역\s*대회|지대|순대|순회\s*대회|기념식|kms|왕국\s*전도\s*학교|파\.?\s*모|파이오니아\s*모임|순회\s*방문|순방)/i;
export const isBig = t => BIG.test(t || '');
export function localStore() {
  const KEY = `daechae-local-${group}`;
  const load = () => { try { return JSON.parse(lsGet(KEY)) || {}; } catch { return {}; } };
  let d = Object.assign({ members: {}, events: {}, stays: {}, memos: {} }, load());
  const subs = new Set();
  const emit = () => subs.forEach(f => f());
  const clearHosp = () => {
    const big = Object.values(d.events).filter(e => !e.auto && isBig(e.text));
    for (const [k, e] of Object.entries(d.events)) if (e.auto === 'sun-hosp' && big.some(b => e.date >= b.date && e.date <= (b.end_date || b.date))) delete d.events[k];
  };
  const put = () => { clearHosp(); lsSet(KEY, JSON.stringify(d)); emit(); };
  addEventListener('storage', e => { if (e.key === KEY) { d = Object.assign({ members: {}, events: {}, stays: {}, memos: {} }, load()); emit(); } });
  const sub = f => { subs.add(f); f(); return () => subs.delete(f); };
  const vals = (o, id = true) => Object.entries(o).map(([k, v]) => (id ? { id: k, ...v } : v));
  return {
    mode: 'local',
    watchMembers: cb => sub(() => cb(vals(d.members).map(({ pw, ...r }) => r))),
    setToken: () => {},
    register: async m => {
      if ((m.pw || '').length < 4) throw err('PW_SHORT');
      if (Object.values(d.members).some(x => x.name === m.name)) throw err('NAME_TAKEN');
      const id = uid(); d.members[id] = { name: m.name, org: m.org, room: m.room, st: m.st, en: m.en, pw: await sha(m.pw) }; put();
      return { id, token: id };
    },
    login: async (id, pw) => {
      const x = d.members[id]; if (!x) throw err('NO_MEMBER');
      const h = await sha(pw || '');
      if (!x.pw) { if ((pw || '').length < 4) throw err('PW_SHORT'); x.pw = h; put(); }
      else if (x.pw !== h) throw err('PW_WRONG');
      return id;
    },
    logout: async () => {},
    saveMember: async m => {
      const x = d.members[getMe()]; if (!x) throw err('SESSION_INVALID');
      if (m.newPw) { if (m.newPw.length < 4) throw err('PW_SHORT'); x.pw = await sha(m.newPw); }
      Object.assign(x, { name: m.name, org: m.org, room: m.room, st: m.st, en: m.en }); put();
    },
    ensureSundays: async (start, end) => {
      const t = new Date(); t.setDate(t.getDate() - 7);
      const pad = n => String(n).padStart(2, '0'), ymd = x => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
      const [y, m, dd] = start.split('-').map(Number); let x = new Date(y, m - 1, dd); if (x < t) x = new Date(t.getFullYear(), t.getMonth(), t.getDate());
      let changed = false;
      for (let i = 0; i < 200 && ymd(x) <= end; i++, x.setDate(x.getDate() + 1)) {
        if (x.getDay() !== 0) continue;
        const k = 'sun-' + ymd(x);
        const dsx = ymd(x), blocked = Object.values(d.events).some(e => !e.auto && isBig(e.text) && dsx >= e.date && dsx <= (e.end_date || e.date));
        if (!d.events[k] && !blocked) { d.events[k] = { date: dsx, text: '회중후대', kind: '투표', owner: '', private: false, done: false, auto: 'sun-hosp' }; changed = true; }
      }
      if (changed) put();
    },
    vote: async (eventId, voter, choice, key, reason) => {
      const ev = d.events[eventId]; if (!ev || !['투표', '축구투표'].includes(ev.kind)) throw err('NO_VOTE');
      d.votes = d.votes || {};
      const v = getMe() ? d.members[getMe()]?.name : (voter || '').trim().slice(0, 20); if (!v) throw err('WHO_EMPTY');
      const k = `${eventId}|${v}`, old = d.votes[k];
      if (old && !getMe() && old.key !== key) throw err('VOTE_TAKEN');
      if (choice === 'cancel') delete d.votes[k]; else d.votes[k] = { event_id: eventId, voter: v, choice, reason: choice === 'no' ? (reason || '').trim().slice(0, 100) || null : null, key: old?.key || key };
      put();
    },
    addComment: async (eventId, who, body, key) => {
      if (!d.events[eventId]) throw err('NO_EVENT'); if (!(who || '').trim()) throw err('WHO_EMPTY'); if (!(body || '').trim()) throw err('TEXT_EMPTY');
      d.comments = d.comments || {}; const id = uid();
      d.comments[id] = { event_id: eventId, who: who.trim().slice(0, 20), body: body.trim().slice(0, 300), created_at: new Date().toISOString(), key }; put(); return id;
    },
    deleteComment: async (id, key) => { const c = (d.comments || {})[id]; if (!c || c.key !== key) throw err('NOT_OWNER'); delete d.comments[id]; put(); },
    watchWeek: (start, end, cb) => sub(() => cb({
      comments: Object.entries(d.comments || {}).filter(([, c]) => d.events[c.event_id] && d.events[c.event_id].date <= end && (d.events[c.event_id].end_date || d.events[c.event_id].date) >= start).map(([id, { key, ...c }]) => ({ id, ...c })).sort((a, b) => a.created_at.localeCompare(b.created_at)),
      votes: Object.values(d.votes || {}).filter(v => d.events[v.event_id] && d.events[v.event_id].date >= start && d.events[v.event_id].date <= end).map(({ key, ...v }) => v),
      events: vals(d.events).filter(e => e.date <= end && (e.end_date || e.date) >= start && (!e.private || e.owner === getMe())).map(({ key, ...e }) => e),
      stays: vals(d.stays).filter(s => s.date >= start && s.date <= end),
      memos: vals(d.memos).filter(m => m.week >= start && m.week <= end),
    })),
    addEvent: async e => { d.events[uid()] = { ...e, end_date: e.end || null, owner: getMe(), done: false, who: e.who || d.members[getMe()]?.name }; put(); },
    updateEvent: async (id, p) => { Object.assign(d.events[id], p); put(); },
    deleteEvent: async id => { delete d.events[id]; put(); },
    addEventAnon: async e => { if (!['회중', '투표', '축구투표', '60기'].includes(e.kind) && !(e.who || '').trim()) throw err('WHO_EMPTY'); const id = uid(), token = uid(); d.events[id] = { ...e, end_date: e.end || null, owner: '', private: false, done: false, key: token }; put(); return { id, token }; },
    editEventAnon: async (id, key, e) => { const x = d.events[id]; if (!x || !x.key || x.key !== key) throw err('NOT_OWNER'); Object.assign(x, { who: e.who, date: e.date, time: e.time, text: e.text, kind: e.kind, color: e.color || null }); put(); },
    editEventAny: async (id, e) => { const x = d.events[id]; if (!x || x.private || x.auto) throw err('NOT_OWNER'); if (!['회중', '투표', '축구투표', '60기'].includes(e.kind) && !(e.who || '').trim()) throw err('WHO_EMPTY'); Object.assign(x, { who: e.who, date: e.date, end_date: e.end || null, time: e.time, text: e.text, kind: e.kind, color: e.color || null }); put(); },
    deleteEventAny: async id => { const x = d.events[id]; if (!x || x.private || x.auto) throw err('NOT_OWNER'); delete d.events[id]; for (const [k, c] of Object.entries(d.comments || {})) if (c.event_id === id) delete d.comments[k]; put(); },
    deleteEventAnon: async (id, key) => { const x = d.events[id]; if (!x || !x.key || x.key !== key) throw err('NOT_OWNER'); delete d.events[id]; put(); },
    editEvent: async (id, e) => { const x = d.events[id]; if (!x || x.owner !== getMe()) throw err('NOT_OWNER'); Object.assign(x, { time: e.time, text: e.text, kind: e.kind, color: e.color || null, private: !!e.private, who: e.who || x.who, end_date: e.end || null }); put(); },
    setStay: async (member, date, stay) => { d.stays[`${member}_${date}`] = { member, date, stay }; put(); },
    setMemo: async (member, week, data) => { const k = `${member}_${week}`; d.memos[k] = { ...d.memos[k], member, week, ...data }; put(); },
    loadRange: async (start, end) => ({
      events: vals(d.events).filter(e => e.date <= end && (e.end_date || e.date) >= start && (!e.private || e.owner === getMe())).map(({ key, ...e }) => e),
      stays: vals(d.stays).filter(x => x.date >= start && x.date <= end),
    }),
  };
}

