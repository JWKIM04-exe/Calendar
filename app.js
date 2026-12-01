import { SUPABASE_URL, SUPABASE_KEY, DEFAULT_GROUP } from './config.js?v=2612012216';
import { parseQuick } from './quick.js?v=2612012216';
import { lunar, holidayName } from './holidays.js?v=2612012216';
import { setup, supabaseStore, localStore, ERR, isBig } from './store.js?v=2612012216';

/* ---------- 도구 ---------- */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const lsDel = k => { try { localStorage.removeItem(k); } catch {} };

// 그룹: 주소의 ?g= 가 있으면 그것, 없으면 마지막에 쓴 그룹 (설치한 앱도 같은 그룹이 열리게)
const cleanG = g => (g || '').replace(/[^\w가-힣-]/g, '').slice(0, 40);
const group = (() => {
  const fromUrl = cleanG(new URLSearchParams(location.search).get('g'));
  let last = null; try { last = cleanG(localStorage.getItem('jd-group')); } catch {}
  const g = fromUrl || last || cleanG(DEFAULT_GROUP) || 'default';
  try {
    localStorage.setItem('jd-group', g);
    const known = new Set(JSON.parse(localStorage.getItem('jd-groups') || '[]')); known.add('default'); known.add(g);
    localStorage.setItem('jd-groups', JSON.stringify([...known]));
  } catch {}
  return g;
})();
const groupLabel = g => (g === 'default' ? '기본' : g);
const SESS_KEY = `daechae-session-${group}`;

// sticky: 서버 설정 안내처럼 계속 보여야 하는 글은 다른 곳에서 지우지 않음
let bannerSticky = false;
function banner(msg, err, sticky) {
  if (!msg && bannerSticky) return;
  if (sticky) bannerSticky = true;
  const b = $('banner'); b.textContent = msg; b.className = 'banner' + (err ? ' err' : ''); b.hidden = !msg;
}
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 1900); }

/* ---------- 상태 ---------- */
let store, members = [], events = [], byDate = new Map();
let session = (() => { try { return JSON.parse(lsGet(SESS_KEY)) || null; } catch { return null; } })();
let me = session?.id || null;
const myInfo = () => members.find(m => m.id === me);
setup({ group, banner, lsGet, lsSet, getMe: () => me });

// 분류: 주덕회중(모두에게 보임) / 개인일정(나만 보임)
const CAT = { cong: '주덕회중', mine: '개인일정', vote: '회중투표', soccer: '축구투표', g60: '60기' };
const DEF_COLORS = { cong: '#1f9d6b', mine: '#f08a24', vote: '#9b4fd6', soccer: '#e5484d', g60: '#8b5a2b' };
const COLOR_KEY = 'jd-cat-colors-v2';
let colors = (() => { try { const c = { ...DEF_COLORS, ...JSON.parse(lsGet(COLOR_KEY)) }; if (c.soccer === '#84cc16') c.soccer = DEF_COLORS.soccer; return c; } catch { return { ...DEF_COLORS }; } })();
let show = { cong: true, mine: true, vote: true, soccer: true, g60: true };
const picked = new Set();   // 누른 분류만 보기 (아무것도 안 누르면 전체)
const applyPick = () => { for (const k of Object.keys(show)) show[k] = !picked.size || picked.has(k); };
let votesBy = new Map(), commentsBy = new Map();
const openCm = new Set();  // 댓글을 펼친 일정
const MYCM_KEY = `jd-my-comments-${group}`;
let myCm = (() => { try { return new Set(JSON.parse(localStorage.getItem(MYCM_KEY) || '[]')); } catch { return new Set(); } })();
const saveMyCm = () => { try { localStorage.setItem(MYCM_KEY, JSON.stringify([...myCm].slice(-500))); } catch {} };
const DEVICE_KEY = (() => { let k = lsGet('jd-device-key'); if (!k) { k = [...crypto.getRandomValues(new Uint8Array(18))].map(b => b.toString(16).padStart(2, '0')).join(''); lsSet('jd-device-key', k); } return k; })();
const isVote = c => c === 'vote' || c === 'soccer';
const catOf = e => (e.kind === '60기' ? 'g60' : e.kind === '축구투표' ? 'soccer' : e.kind === '투표' ? 'vote' : e.private || e.kind === '개인' ? 'mine' : 'cong');
const KEYS_KEY = `jd-anon-keys-${group}`;
let keys = (() => { try { return JSON.parse(lsGet(KEYS_KEY)) || {}; } catch { return {}; } })();
const saveKeys = () => lsSet(KEYS_KEY, JSON.stringify(keys));
const whoOf = e => (catOf(e) !== 'mine' ? '' : e.who || members.find(m => m.id === e.owner)?.name || '');
const shortName = n => (n && n.length === 3 && /^[가-힣]+$/.test(n) ? n.slice(1) : n || '');
// 누구나 고칠 수 있음 (나만 보기 일정은 본인만, 매주 자동 투표는 고정)
const mineOwned = e => !!(me && e.owner === me);
const canEdit = e => !e.auto && (!e.private || mineOwned(e));
const WHO_KEY = 'jd-who';
const defaultWho = () => (me ? myInfo()?.name : '') || lsGet(WHO_KEY) || '';
// '이름 저장하기' 체크: 켜면 이 기기에 이름을 기억, 끄면 지움
const saveOn = () => lsGet('jd-who-save') !== '0';
function rememberWho(name, on) {
  lsSet('jd-who-save', on ? '1' : '0');
  if (on && name) lsSet(WHO_KEY, name); else if (!on) lsDel(WHO_KEY);
  if (typeof renderNag === 'function') setTimeout(renderNag);
}
// 사람별 개인일정 기본색: 이름으로 정해지고(김지웅은 파랑), 메뉴에서 바꿀 수 있음
const PERSON_PALETTE = ['#2f6fdf', '#f08a24', '#d23c7a', '#2aa6b8', '#d6a21f', '#5b5bd6', '#c2410c', '#0f766e'];
const PERSON_FIXED = { '김지웅': '#2f6fdf' };
const PC_KEY = `jd-person-colors-${group}`;
let personOver = (() => { try { return JSON.parse(lsGet(PC_KEY)) || {}; } catch { return {}; } })();
function personColor(name) {
  name = (name || '').trim(); if (!name) return colors.mine;
  if (personOver[name]) return personOver[name];
  if (PERSON_FIXED[name]) return PERSON_FIXED[name];
  let h = 0; for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const free = PERSON_PALETTE.filter(c => c !== PERSON_FIXED['김지웅']);
  return free[h % free.length];
}
const colorOfEv = e => e.color || (catOf(e) === 'mine' && whoOf(e) ? personColor(whoOf(e)) : colors[catOf(e)]);
function applyColors() {
  document.querySelectorAll('[data-cat]').forEach(b => b.style.setProperty('--c', colors[b.dataset.cat]));
  renderLegend();
}

/* ---------- 달 ---------- */
let mCur = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let sel = ymd(new Date());
const gridStart = m => addDays(m, -m.getDay());
const rowsOf = m => { const last = new Date(m.getFullYear(), m.getMonth() + 1, 0); return Math.ceil((Math.round((last - gridStart(m)) / 864e5) + 1) / 7); };

function voteCount(id) { const v = votesBy.get(id) || []; return { y: v.filter(x => x.choice === 'yes').length, n: v.filter(x => x.choice === 'no').length }; }
const voterName = () => (me ? myInfo()?.name : lsGet(WHO_KEY)) || '';
const endOf = e => e.end_date || e.date;
const isMulti = e => !!e.end_date && e.end_date > e.date;
const rangeLabel = e => { const a = parse(e.date), b = parse(endOf(e)); return `${a.getMonth() + 1}/${a.getDate()}~${a.getMonth() === b.getMonth() ? '' : b.getMonth() + 1 + '/'}${b.getDate()}`; };
// 큰 행사(순회방문·순방·지역대회·KMS 등)가 걸린 날의 회중후대는 화면에서도 빼기 (서버 설정이 늦어도 바로 반영)
function dropHosp(list) {
  const big = list.filter(e => !e.auto && isBig(e.text));
  if (!big.length) return list;
  return list.filter(e => !(e.auto === 'sun-hosp' && big.some(b => e.date >= b.date && e.date <= (b.end_date || b.date))));
}
function rebuildIndex() {
  byDate = new Map();
  for (const e of events) {
    if (!show[catOf(e)]) continue;
    // 여러 날 일정은 기간의 날마다 넣음
    let d = parse(e.date); const last = endOf(e);
    for (let i = 0; i < 400; i++) {
      const ds = ymd(d); if (ds > last) break;
      if (!byDate.has(ds)) byDate.set(ds, []);
      byDate.get(ds).push(e);
      d = addDays(d, 1);
    }
  }
  // 여러 날 일정을 먼저 (막대가 줄 맞게), 그다음 시간 순
  for (const list of byDate.values()) list.sort((a, b) => (isMulti(b) - isMulti(a)) || (isMulti(a) && isMulti(b) ? a.date.localeCompare(b.date) || endOf(b).localeCompare(endOf(a)) || a.id.localeCompare(b.id) : 0)
    || (a.time || '99').localeCompare(b.time || '99') || (a.private ? 1 : 0) - (b.private ? 1 : 0));
}
// 칸 안 막대: 시작·중간·끝 모양, 글자는 시작일과 주의 첫날(일요일)에만
function barHtml(e, ds, wd) {
  if (!isMulti(e)) return `<i style="--c:${colorOfEv(e)}">${whoOf(e) ? `<b>${esc(shortName(whoOf(e)))}</b>` : ''}${esc(e.text)}</i>`;
  const pos = ds === e.date ? 's' : ds === endOf(e) ? 'e' : 'm';
  const label = ds === e.date || wd === 0;
  return `<i class="ml ${pos}" style="--c:${colorOfEv(e)}">${label ? (whoOf(e) ? `<b>${esc(shortName(whoOf(e)))}</b>` : '') + esc(e.text) : '&nbsp;'}</i>`;
}

// 칸 높이에 들어가는 일정 줄 수 (최소 3줄)
function slotsFor(rows) {
  const cs = getComputedStyle(document.documentElement), px = v => parseFloat(cs.getPropertyValue(v)) || 0;
  const head = px('--padt') + 1.5 + px('--nh') + px('--luh') + 2 + 3 + 1.5, line = px('--bh') + 2;
  const mh = pager.clientHeight - parseFloat(getComputedStyle(panels[1]).paddingBottom || 0);
  const gap = parseFloat(getComputedStyle(panels[1]).rowGap) || 5;
  const cell = (mh - gap * (rows - 1)) / rows;
  return Math.max(2, Math.min(8, Math.floor((cell - head + 2) / line)));
}
function monthHtml(m) {
  const s = gridStart(m), rows = rowsOf(m), today = ymd(new Date());
  const max = slotsFor(rows);
  let h = '', bars = '';
  for (let r = 0; r < rows; r++) {
    const rowStart = ymd(addDays(s, r * 7)), rowEnd = ymd(addDays(s, r * 7 + 6));
    // 이 주에 걸친 여러 날 일정: 줄(lane)을 정해서 한 막대로 그림
    const multi = [...new Set(events.filter(e => isMulti(e) && show[catOf(e)] && e.date <= rowEnd && endOf(e) >= rowStart))]
      .sort((a, b) => a.date.localeCompare(b.date) || endOf(b).localeCompare(endOf(a)) || a.id.localeCompare(b.id));
    const laneOf = new Map(), used = [];   // used[lane] = 그 줄에서 차지한 요일들
    for (const e of multi) {
      const c1 = Math.max(0, Math.round((parse(e.date) - parse(rowStart)) / 864e5)), c2 = Math.min(6, Math.round((parse(endOf(e)) - parse(rowStart)) / 864e5));
      let lane = 0;
      while (used[lane] && used[lane].some(c => c >= c1 && c <= c2)) lane++;
      (used[lane] ||= []).push(...Array.from({ length: c2 - c1 + 1 }, (_, i) => c1 + i));
      laneOf.set(e.id, { lane, c1, c2 });
      if (lane < max) {
        const outAll = [c1, c2].every(c => addDays(s, r * 7 + c).getMonth() !== m.getMonth());
        const label = (whoOf(e) ? `<b>${esc(shortName(whoOf(e)))}</b>` : '') + esc(e.text);
        bars += `<div class="mbar${e.date >= rowStart ? ' s' : ''}${endOf(e) <= rowEnd ? ' e' : ''}${outAll ? ' out' : ''}" style="grid-row:${r + 1};grid-column:${c1 + 1} / ${c2 + 2};--lane:${lane};--c:${colorOfEv(e)}" aria-hidden="true">${label}</div>`;
      }
    }
    for (let c = 0; c < 7; c++) {
      const d = addDays(s, r * 7 + c), ds = ymd(d), wd = d.getDay(), out = d.getMonth() !== m.getMonth();
      const hn = holidayName(d);
      const lu = (wd === 0 || (d.getDate() === 1 && !out)) ? lunar(d) : null;
      const all = byDate.get(ds) || [];
      // 이 날을 지나는 막대 줄 수만큼 자리를 비워 두고, 하루짜리 일정을 그 아래에
      const lanesHere = multi.filter(e => { const L = laneOf.get(e.id); return L.c1 <= c && c <= L.c2; }).map(e => laneOf.get(e.id).lane);
      const reserve = Math.min(max, lanesHere.length ? Math.max(...lanesHere) + 1 : 0);
      const singles = all.filter(e => !isMulti(e));
      const hiddenMulti = lanesHere.filter(l => l >= max).length;
      const room = Math.max(0, max - reserve);
      const more = Math.max(0, singles.length - room) + hiddenMulti;   // '+n'은 칸 오른쪽 위에 작게
      const cls = ['c', 's' + wd, out ? 'out' : '', hn ? 'hol' : '', ds === today ? 'today' : '', ds === sel && !out ? 'sel' : ''].filter(Boolean).join(' ');
      h += `<div class="${cls}" data-d="${ds}" style="grid-row:${r + 1};grid-column:${c + 1}" role="button" tabindex="-1" aria-label="${d.getMonth() + 1}월 ${d.getDate()}일 ${DOW[wd]}요일${hn ? ' ' + esc(hn) : ''}, 일정 ${all.length}개">`
        + `<span class="n">${d.getDate()}</span>`
        + (hn ? `<span class="lu hn">${esc(hn)}</span>` : `<span class="lu">${lu ? (lu.leap ? '윤' : '') + lu.m + '.' + lu.d : '&nbsp;'}</span>`)
        + `<span class="evs">${'<i class="ph">&nbsp;</i>'.repeat(reserve)}${singles.slice(0, room).map(e => barHtml(e, ds, wd)).join('')}${more ? `<em>+${more}</em>` : ''}</span></div>`;
    }
  }
  return { h: h + bars, rows };
}

const pager = $('pager'), panels = [...pager.children];
function renderMonths() {
  [-1, 0, 1].forEach((o, i) => { const { h, rows } = monthHtml(addMonths(mCur, o)); panels[i].innerHTML = h; panels[i].style.setProperty('--rows', rows); });
  $('ym').textContent = `${mCur.getFullYear()}년 ${mCur.getMonth() + 1}월`;
  updatePill();
}
const center = () => { pager.scrollLeft = pager.clientWidth; };

function setSel(ds) {
  sel = ds;
  pager.querySelectorAll('.c.sel').forEach(c => c.classList.remove('sel'));
  pager.querySelectorAll(`.c[data-d="${ds}"]:not(.out)`).forEach(c => c.classList.add('sel'));
  updatePill();
}
function updatePill() {
  const d = parse(sel);
  $('addTxt').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일에 추가`;
}

// 옆으로 밀어서 달 넘기기: 가운데 칸으로 돌아오면서 달을 바꿈
let settleT = 0, moving = false;
function settle() {
  const w = pager.clientWidth; if (!w) return;
  const idx = Math.round(pager.scrollLeft / w);
  if (idx !== 1) {
    mCur = addMonths(mCur, idx - 1);
    const d = parse(sel);
    if (d.getMonth() !== mCur.getMonth() || d.getFullYear() !== mCur.getFullYear()) {
      const t = new Date(), same = t.getMonth() === mCur.getMonth() && t.getFullYear() === mCur.getFullYear();
      sel = same ? ymd(t) : ymd(mCur);
    }
    renderMonths(); center(); watchRange();
  }
  moving = false;
}
pager.addEventListener('scroll', () => { moving = true; clearTimeout(settleT); settleT = setTimeout(settle, 140); }, { passive: true });
if ('onscrollend' in window) pager.addEventListener('scrollend', () => { clearTimeout(settleT); settle(); });
let rzT = 0;
addEventListener('resize', () => { center(); clearTimeout(rzT); rzT = setTimeout(renderMonths, 150); });

function goMonth(delta) { pager.scrollTo({ left: pager.clientWidth * (1 + delta), behavior: 'smooth' }); }
function jumpTo(ds) {
  const d = parse(ds);
  mCur = new Date(d.getFullYear(), d.getMonth(), 1); sel = ds;
  renderMonths(); center(); watchRange();
}

pager.addEventListener('click', e => {
  const c = e.target.closest('.c'); if (!c) return;
  const ds = c.dataset.d, d = parse(ds);
  if (c.classList.contains('out')) { sel = ds; goMonth(d < mCur ? -1 : 1); return; }
  if (sel === ds) openDay(ds); else setSel(ds);
});
addEventListener('keydown', e => {
  if (e.target.closest('input,textarea,select,dialog')) return;
  if (e.key === 'ArrowLeft') goMonth(-1);
  if (e.key === 'ArrowRight') goMonth(1);
});

/* ---------- 분류 버튼 ---------- */
function renderLegend() {
  $('legend').innerHTML = Object.keys(CAT).map(k => `<button class="lg ${picked.has(k) ? 'on' : picked.size ? 'off' : ''} ${k === 'mine' ? 'multi' : ''}" data-lg="${k}" style="--c:${colors[k]}" aria-pressed="${picked.has(k)}"><i></i>${CAT[k]}</button>`).join('');
}
$('legend').addEventListener('click', e => {
  const b = e.target.closest('[data-lg]'); if (!b) return;
  const k = b.dataset.lg;
  if (picked.has(k)) picked.delete(k); else picked.add(k);
  if (picked.size === Object.keys(show).length) picked.clear();   // 다 고르면 전체 보기로
  applyPick();
  renderLegend(); rebuildIndex(); renderMonths();
});

/* ---------- 데이터 ---------- */
let unWatch = null;
const ensured = new Set();  // 범위별로 한 번만 (새로고침하면 다시 확인)
let reasonFor = null;  // 불참 이유를 적는 중인 투표
let wFrom = null, wTo = null, lastSig = '';   // 지금 불러와 둔 달 범위
function watchRange(force) {
  if (!store) return;
  // 1년치(앞뒤 6달)를 한 번에 받아 둠. 앞뒤 2달이 그 안에 있으면 다시 받지 않음
  if (!force && unWatch && wFrom && addMonths(mCur, -2) >= wFrom && addMonths(mCur, 2) <= wTo) return;
  if (unWatch) unWatch();
  wFrom = addMonths(mCur, -6); wTo = addMonths(mCur, 6);
  const start = ymd(gridStart(wFrom)), end = ymd(addDays(gridStart(addMonths(wTo, 1)), 6));
  // 매주 일요일 '회중후대' 투표 (서버가 없는 것만 만듦)
  if (store.ensureSundays && !ensured.has(start + end)) { ensured.add(start + end); store.ensureSundays(start, end); }
  unWatch = store.watchWeek(start, end, d => {
    const sig = JSON.stringify(d);
    if (sig === lastSig) return;   // 바뀐 게 없으면 다시 그리지 않음 (깜빡임 방지)
    lastSig = sig;
    events = dropHosp(d.events || []);
    commentsBy = new Map();
    for (const c of d.comments || []) { if (!commentsBy.has(c.event_id)) commentsBy.set(c.event_id, []); commentsBy.get(c.event_id).push(c); }
    votesBy = new Map();
    for (const v of d.votes || []) { if (!votesBy.has(v.event_id)) votesBy.set(v.event_id, []); votesBy.get(v.event_id).push(v); }
    rebuildIndex();
    if (!moving) renderMonths();
    if ($('dayDlg').open && !['vWho', 'vReason'].includes(document.activeElement?.id) && !document.activeElement?.classList.contains('cmf')) renderDay();
  });
}

/* ---------- 하루 보기 ---------- */
let dayDs = null;
function openDay(ds) { dayDs = ds; reasonFor = null; renderDay(); if (!$('dayDlg').open) $('dayDlg').showModal(); }
function renderDay() {
  const d = parse(dayDs), hn = holidayName(d), lu = lunar(d);
  $('dTitle').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 ${DOW[d.getDay()]}요일`;
  $('dSub').innerHTML = [lu ? `음력 ${lu.leap ? '윤' : ''}${lu.m}.${lu.d}` : '', hn ? `<span class="h">${esc(hn)}</span>` : ''].filter(Boolean).join(' · ');
  const list = (byDate.get(dayDs) || []);
  const hasVote = list.some(e => isVote(catOf(e)));
  const mineName = voterName();
  const head = hasVote && !me ? `<li class="vwho"><div style="flex:1"><label class="lbl" for="vWho">투표할 이름</label><input id="vWho" class="inp" maxlength="20" placeholder="이름" value="${esc(mineName)}" autocomplete="off"></div></li>` : '';
  $('dList').innerHTML = list.length ? head + list.map(e => {
    const sub = `${CAT[catOf(e)]}${isMulti(e) ? ' · ' + rangeLabel(e) : ''}${e.auto ? ' · 매주 일요일' : ''}${e.time ? ' · ' + esc(e.time) : ''}${whoOf(e) ? ' · ' + esc(whoOf(e)) : ''}${e.private ? ' · 나만 보기' : ''}`;
    if (isVote(catOf(e))) {
      const vs = votesBy.get(e.id) || [], ys = vs.filter(v => v.choice === 'yes'), ns = vs.filter(v => v.choice === 'no');
      const myc = vs.find(v => v.voter === mineName)?.choice;
      return `<li class="vote" style="--c:${colorOfEv(e)}"><span class="bar"></span><div class="tx"><small>${sub}</small><b>${esc(e.text)}</b>
        <div class="vbtns"><button class="yes ${myc === 'yes' ? 'on' : ''}" data-vote="${esc(e.id)}" data-ch="yes" aria-pressed="${myc === 'yes'}">참가 <span>${ys.length}</span></button><button class="no ${myc === 'no' ? 'on' : ''}" data-vote="${esc(e.id)}" data-ch="no" aria-pressed="${myc === 'no'}">불참 <span>${ns.length}</span></button></div>
        ${reasonFor === e.id ? `<div class="vreason"><input id="vReason" class="inp" maxlength="100" placeholder="불참 이유 (선택)" value="${esc(vs.find(v => v.voter === mineName)?.reason || '')}" enterkeyhint="done"><div class="row" style="margin-top:8px">${myc === 'no' ? `<button class="btn" data-vcancel="${esc(e.id)}">투표 취소</button>` : `<button class="btn" data-vclose="1">닫기</button>`}<button class="btn pri" data-vno="${esc(e.id)}">${myc === 'no' ? '이유 저장' : '불참으로 투표'}</button></div></div>` : ''}
        <div class="vnames"><div class="vy"><b>참가</b> ${ys.length ? ys.map(v => esc(v.voter)).join(', ') : '아직 없음'}</div><div class="vn"><b>불참</b> ${ns.length ? ns.map(v => esc(v.voter) + (v.reason ? ` <span class="rs">(${esc(v.reason)})</span>` : '')).join(', ') : '아직 없음'}</div></div>
        ${cmPanel(e)}</div>${acts(e)}</li>`;
    }
    return `<li style="--c:${colorOfEv(e)}"><span class="bar"></span><div class="tx"><small>${sub}</small><b>${esc(e.text)}</b>${cmPanel(e)}</div>${acts(e)}</li>`;
  }).join('') : '<li class="empty">일정이 없어요</li>';
}
$('dList').addEventListener('input', e => { if (e.target.id === 'vWho' && saveOn()) lsSet(WHO_KEY, e.target.value.trim()); });

/* ---------- 댓글 ---------- */
const cmTime = iso => { const d = new Date(iso), t = new Date(); const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`; return ymd(d) === ymd(t) ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`; };
function acts(e) {
  const n = (commentsBy.get(e.id) || []).length;
  return `<div class="acts">${canEdit(e) ? `<button class="go" data-edit="${esc(e.id)}">수정</button>` : ''}<button class="go cm ${openCm.has(e.id) ? 'on' : ''}" data-cm="${esc(e.id)}" aria-expanded="${openCm.has(e.id)}">댓글${n ? ' ' + n : ''}</button></div>`;
}
function cmPanel(e) {
  if (!openCm.has(e.id)) return '';
  const list = commentsBy.get(e.id) || [];
  const who = me ? myInfo()?.name : voterName();
  return `<div class="cms">${list.length ? list.map(c => `<div class="cmi"><b>${esc(c.who)}</b><span class="cb">${esc(c.body)}</span><span class="ct">${cmTime(c.created_at)}</span>${myCm.has(c.id) ? `<button class="cx" data-cmdel="${esc(c.id)}" aria-label="댓글 지우기">×</button>` : ''}</div>`).join('') : '<p class="cme">아직 댓글이 없어요</p>'}
    <div class="cmrow">${me ? '' : `<input class="inp cmf cmw" data-cmwho="${esc(e.id)}" maxlength="20" placeholder="이름" value="${esc(who || '')}" autocomplete="off">`}<input class="inp cmf" data-cmin="${esc(e.id)}" maxlength="300" placeholder="댓글 쓰기" autocomplete="off" enterkeyhint="send"><button class="btn pri" data-cmsend="${esc(e.id)}">등록</button></div></div>`;
}
async function sendComment(id, btn) {
  const box = $('dList').querySelector(`[data-cmin="${id}"]`), body = (box?.value || '').trim();
  const who = me ? myInfo()?.name : ($('dList').querySelector(`[data-cmwho="${id}"]`)?.value || '').trim();
  if (!who) { toast('이름을 적어 주세요'); $('dList').querySelector(`[data-cmwho="${id}"]`)?.focus(); return; }
  if (!body) { box?.focus(); return; }
  if (!me && saveOn()) lsSet(WHO_KEY, who);
  if (btn) btn.disabled = true;
  try {
    const cid = await store.addComment(id, who, body, DEVICE_KEY);
    if (cid) { myCm.add(cid); saveMyCm(); }
    if (box) box.value = '';
    document.activeElement?.blur?.();
    renderDay();
  } catch (x) { failed(x); toast(x.message); }
  finally { if (btn) btn.disabled = false; }
}
$('dList').addEventListener('click', async e => {
  const t = e.target.closest('[data-cm]');
  if (t) { const id = t.dataset.cm; openCm.has(id) ? openCm.delete(id) : openCm.add(id); renderDay(); if (openCm.has(id)) $('dList').querySelector(`[data-cmin="${id}"]`)?.focus(); return; }
  const sb = e.target.closest('[data-cmsend]'); if (sb) { sendComment(sb.dataset.cmsend, sb); return; }
  const db = e.target.closest('[data-cmdel]');
  if (db) {
    try { await store.deleteComment(db.dataset.cmdel, DEVICE_KEY); myCm.delete(db.dataset.cmdel); saveMyCm(); toast('댓글을 지웠어요'); renderDay(); }
    catch (x) { toast(x.message); }
  }
});
$('dList').addEventListener('keydown', e => {
  const id = e.target.dataset?.cmin;
  if (id && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); sendComment(id, $('dList').querySelector(`[data-cmsend="${id}"]`)); }
});
async function sendVote(id, choice, reason, btn, whoInput = $('vWho')) {
  const name = me ? myInfo()?.name : (whoInput?.value.trim() || '');
  if (!name) { toast('투표할 이름을 적어 주세요'); whoInput?.focus(); return false; }
  if (!me && saveOn()) lsSet(WHO_KEY, name);
  if (btn) btn.disabled = true;
  try {
    await store.vote(id, name, choice, DEVICE_KEY, reason);
    toast(choice === 'cancel' ? '투표를 취소했어요' : choice === 'yes' ? '참가로 투표했어요' : reason ? '불참으로 투표했어요 (이유 저장)' : '불참으로 투표했어요');
    return true;
  } catch (x) { failed(x); toast(x.message); return false; }
  finally { if (btn) btn.disabled = false; }
}
$('dList').addEventListener('click', async e => {
  const nob = e.target.closest('[data-vno]');
  if (nob) { if (await sendVote(nob.dataset.vno, 'no', $('vReason')?.value || '', nob)) { reasonFor = null; renderDay(); } return; }
  const cb = e.target.closest('[data-vcancel]');
  if (cb) { if (await sendVote(cb.dataset.vcancel, 'cancel', '', cb)) { reasonFor = null; renderDay(); } return; }
  if (e.target.closest('[data-vclose]')) { reasonFor = null; renderDay(); return; }
  const b = e.target.closest('[data-vote]'); if (!b) return;
  const name = me ? myInfo()?.name : ($('vWho')?.value.trim() || '');
  if (!name) { toast('투표할 이름을 적어 주세요'); $('vWho')?.focus(); return; }
  const id = b.dataset.vote, cur = (votesBy.get(id) || []).find(v => v.voter === name)?.choice;
  // 불참은 이유 칸을 먼저 보여 주고, 참가는 바로 (같은 걸 다시 누르면 취소)
  if (b.dataset.ch === 'no') { reasonFor = reasonFor === id ? null : id; renderDay(); $('vReason')?.focus(); return; }
  await sendVote(id, cur === 'yes' ? 'cancel' : 'yes', '', b);
  reasonFor = null;
});
$('dList').addEventListener('keydown', e => { if (e.target.id === 'vReason' && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('dList').querySelector('[data-vno]')?.click(); } });
$('dList').addEventListener('click', e => { const b = e.target.closest('[data-edit]'); if (b) openEdit(b.dataset.edit); });
$('dAdd').addEventListener('click', () => openAdd(dayDs));

/* ---------- 일정 추가·수정 ---------- */
let editId = null, fCat = 'cong', pickColor = null;
const KIND = { cong: '회중', mine: '개인', vote: '투표', soccer: '축구투표', g60: '60기' };
const SWATCHES = ['#3b7cf6', '#1f9d6b', '#f08a24', '#e5484d', '#d23c7a', '#9b4fd6', '#d6a21f', '#2aa6b8', '#7a4b2a', '#6b7280'];
function setCat(box, cat) {
  box.querySelectorAll('[data-cat]').forEach(b => b.classList.toggle('on', b.dataset.cat === cat));
}
function setFCat(cat) {
  fCat = cat; setCat($('fCat'), cat);
  $('fWhoWrap').hidden = cat !== 'mine';
  $('fEndWrap').hidden = isVote(cat);
  $('fCatHint').textContent = isVote(cat) ? '날짜를 누르면 참가·불참 투표를 할 수 있어요. 누가 투표했는지 모두 볼 수 있어요' : cat === 'cong' ? '회중 모두에게 보여요 (이름 없이)' : cat === 'g60' ? '60기 일정 · 모두에게 보여요 (이름 없이)' : '이름과 함께 보여요' + (me ? ' · 아래 \'나만 보기\'를 켜면 나만 볼 수 있어요' : '');
  $('fPrivWrap').hidden = !(me && cat === 'mine') || (editId && !mineOwned(events.find(x => x.id === editId) || {}));
  renderSwatches();
}
function renderSwatches() {
  const base = fCat === 'mine' ? personColor($('fWho').value) : colors[fCat], custom = pickColor && !SWATCHES.includes(pickColor);
  $('fColors').innerHTML =
    `<button type="button" class="sw auto ${!pickColor ? 'on' : ''}" data-col="" style="--s:${base}">${fCat === 'mine' ? '사람 기본색' : '분류 색'}</button>` +
    SWATCHES.map(c => `<button type="button" class="sw ${pickColor === c ? 'on' : ''}" data-col="${c}" style="--s:${c}" aria-label="색 ${c}"></button>`).join('') +
    `<label class="sw pick ${custom ? 'on' : ''}" style="--s:${custom ? pickColor : 'transparent'}" title="원하는 색"><input type="color" id="fColorPick" value="${pickColor || base}" aria-label="원하는 색 고르기"></label>`;
  $('fColorNow').style.background = pickColor || base;
}
$('fColors').addEventListener('click', e => { const b = e.target.closest('[data-col]'); if (!b) return; pickColor = b.dataset.col || null; renderSwatches(); });
$('fColors').addEventListener('input', e => { if (e.target.id === 'fColorPick') { pickColor = e.target.value; renderSwatches(); } });
$('fWho').addEventListener('input', () => { if (fCat === 'mine') renderSwatches(); });
$('fCat').addEventListener('click', e => { const b = e.target.closest('[data-cat]'); if (b) setFCat(b.dataset.cat); });

function openAdd(ds) {
  editId = null; pickColor = null;
  $('fWho').value = defaultWho(); $('fPrivate').checked = false; $('fWhoSave').checked = saveOn();
  const d = parse(ds);
  $('evT').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 일정 추가`;
  $('fText').value = ''; $('fTime').value = ''; $('fDate').value = ds; $('fEnd').value = ''; $('evErr').textContent = '';
  $('evDel').hidden = true; $('evOk').textContent = '저장';
  setFCat(['mine', 'vote', 'soccer', 'g60'].includes(lsGet('jd-last-cat')) ? lsGet('jd-last-cat') : 'cong');
  $('evDlg').querySelector('details').open = false;
  $('evDlg').showModal(); (fCat === 'mine' && !$('fWho').value ? $('fWho') : $('fText')).focus();
}
function openEdit(id) {
  const ev = events.find(x => x.id === id); if (!ev || !canEdit(ev)) return;
  editId = id; pickColor = ev.color || null;
  $('fWho').value = whoOf(ev); $('fPrivate').checked = !!ev.private; $('fWhoSave').checked = saveOn();
  $('evT').textContent = '일정 수정';
  $('fText').value = ev.text || ''; $('fTime').value = ev.time || ''; $('fDate').value = ev.date; $('fEnd').value = isMulti(ev) ? ev.end_date : ''; $('evErr').textContent = '';
  $('evDel').hidden = false; $('evOk').textContent = '수정';
  setFCat(catOf(ev));
  $('evDlg').querySelector('details').open = !!ev.color;
  $('evDlg').showModal();
}
$('evFrm').addEventListener('submit', async e => {
  e.preventDefault();
  const who = $('fWho').value.trim(), text = $('fText').value.trim(), date = $('fDate').value;
  if (!who && fCat === 'mine') { $('evErr').textContent = ERR.WHO_EMPTY; $('fWho').focus(); return; }
  if (!text) { $('evErr').textContent = '내용을 적어 주세요.'; $('fText').focus(); return; }
  if (!date) { $('evErr').textContent = '날짜를 골라 주세요.'; return; }
  const endIn = isVote(fCat) ? '' : $('fEnd').value;
  if (endIn && endIn < date) { $('evErr').textContent = '종료일이 시작일보다 빨라요.'; $('fEnd').focus(); return; }
  const priv = !!(me && fCat === 'mine' && $('fPrivate').checked);
  const data = { who: fCat === 'mine' ? who : '', date, end: endIn && endIn > date ? endIn : null, time: $('fTime').value, text, kind: KIND[fCat], color: pickColor, private: priv };
  $('evOk').disabled = true;
  try {
    const old = editId ? events.find(x => x.id === editId) : null;
    if (old && !mineOwned(old)) {
      await store.editEventAny(old.id, data);
      toast('수정했어요');
    } else if (old) {
      if (old.date !== date) { await store.addEvent({ ...data, owner: me, done: false }); await store.deleteEvent(old.id); }
      else await store.editEvent(old.id, data);
      toast('수정했어요');
    } else {
      await addOne(data);
      lsSet('jd-last-cat', fCat); if (fCat === 'mine') rememberWho(who, $('fWhoSave').checked);
      const d = parse(date); toast(`${d.getMonth() + 1}월 ${d.getDate()}일에 추가했어요`);
    }
    $('evDlg').close(); if ($('dayDlg').open) $('dayDlg').close();  // 저장하면 하루 보기 창도 닫고 달력으로
  } catch (x) { failed(x, $('evErr')); }
  finally { $('evOk').disabled = false; }
});
// 로그인했으면 내 이름으로, 아니면 이름만 적고 (열쇠는 이 기기에 보관)
async function addOne(data) {
  if (me) return store.addEvent({ ...data, owner: me, done: false });
  const r = await store.addEventAnon(data);
  if (r?.id && r?.token) { keys[r.id] = r.token; saveKeys(); }
}
$('evDel').addEventListener('click', async () => {
  if (!editId) return;
  $('evDel').disabled = true;
  try {
    const ev = events.find(x => x.id === editId);
    if (ev && mineOwned(ev)) await store.deleteEvent(editId);
    else { await store.deleteEventAny(editId); if (keys[editId]) { delete keys[editId]; saveKeys(); } }
    toast('지웠어요'); $('evDlg').close(); if ($('dayDlg').open) $('dayDlg').close();
  }
  catch (x) { failed(x, $('evErr')); }
  finally { $('evDel').disabled = false; }
});
function failed(x, where) {
  if (x.code === 'SESSION_INVALID') { setSession(null); openJoin(); }
  // 회중·투표 일정인데 서버가 이름을 요구하면 = 서버 설정(supabase.sql)이 옛날 것
  if (store?.mode === 'supabase' && x.code === 'WHO_EMPTY' && (where === $('evErr') ? fCat !== 'mine' : true))
    x = new Error('서버 설정이 최신이 아니에요. Supabase SQL Editor에서 supabase.sql 전체를 다시 실행해 주세요.');
  if (where) where.textContent = x.message; else banner(x.message, true);
}

/* ---------- 빠르게 추가 ---------- */
let qItems = [], qCat = 'cong';
const qLabel = ds => { const d = parse(ds); return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})`; };
const qCatOf = q => q.cat || qCat;
function qPreview() {
  qItems = parseQuick($('qIn').value);
  $('qPrev').innerHTML = qItems.map(q => q.error
    ? `<div class="qi bad">${esc(q.src)} — ${esc(q.error)}</div>`
    : `<div class="qi" style="--c:${q.color || (qCatOf(q) === 'mine' ? personColor($('qWho').value) : colors[qCatOf(q)])}"><span class="qd">${qLabel(q.date)}${q.end && !isVote(qCatOf(q)) ? ' ~ ' + qLabel(q.end) : ''}</span>${q.time ? `<span class="qt">${q.time}</span>` : ''}<span class="qx">${esc(q.text)}</span><span class="qg">${CAT[qCatOf(q)]}${q.guessedDate ? ' · 오늘' : ''}</span></div>`).join('');
  const ok = qItems.filter(q => !q.error).length;
  $('qWhoWrap').hidden = !(qCat === 'mine' || qItems.some(q => !q.error && qCatOf(q) === 'mine'));
  $('qOk').disabled = !ok; $('qOk').textContent = ok > 1 ? `${ok}개 추가` : '추가';
}
$('qIn').addEventListener('input', qPreview);
$('qWho').addEventListener('input', qPreview);
$('qIn').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('quick').requestSubmit(); } });
$('qCat').addEventListener('click', e => { const b = e.target.closest('[data-cat]'); if (!b) return; qCat = b.dataset.cat; setCat($('qCat'), qCat); qPreview(); });
$('quick').addEventListener('submit', async e => {
  e.preventDefault();
  const who = $('qWho').value.trim();
  const good = qItems.filter(q => !q.error); if (!good.length) return;
  if (!who && good.some(q => qCatOf(q) === 'mine')) { toast(ERR.WHO_EMPTY); $('qWho').focus(); return; }
  if (!$('qWhoWrap').hidden) rememberWho(who, $('qWhoSave').checked);
  $('qOk').disabled = true;
  let n = 0;
  for (const q of good) {
    const cat = qCatOf(q);
    try { await addOne({ who: cat === 'mine' ? who : '', date: q.date, end: isVote(cat) ? null : q.end, time: q.time, text: q.text.slice(0, 200), kind: KIND[cat], color: q.color, private: !!(me && q.private && cat === 'mine') }); n++; }
    catch (x) { failed(x); toast(store?.mode === 'supabase' && x.code === 'WHO_EMPTY' && qCatOf(q) !== 'mine' ? '서버 설정이 최신이 아니에요. supabase.sql을 다시 실행해 주세요.' : x.message); break; }
  }
  if (n) {
    toast(n === 1 ? `${qLabel(good[0].date)}에 추가했어요` : `${n}개 추가했어요`);
    $('qIn').value = good.slice(n).map(q => q.src).concat(qItems.filter(q => q.error).map(q => q.src)).join(', ');
    qPreview();
    if (!$('qIn').value) { $('qDlg').close(); jumpTo(good[0].date); }
  }
  $('qOk').disabled = !qItems.some(q => !q.error);
});
$('quickBtn').addEventListener('click', () => {
  $('qWho').value = $('qWho').value || defaultWho(); $('qWhoSave').checked = saveOn();
  setCat($('qCat'), qCat); qPreview(); $('qDlg').showModal(); $('qIn').focus();
});

/* ---------- 검색 ---------- */
let sPool = null;
async function sLoad() {
  const t = new Date();
  try { sPool = dropHosp((await store.loadRange(ymd(addMonths(t, -6)), ymd(addMonths(t, 13)))).events); } catch (x) { sPool = events; }
  sRender();
}
function sRender() {
  const q = $('sIn').value.trim().toLowerCase();
  if (!q) { $('sList').innerHTML = '<li class="empty">찾을 말을 적어 주세요</li>'; return; }
  if (!sPool) { $('sList').innerHTML = '<li class="empty">불러오는 중…</li>'; return; }
  const hits = sPool.filter((e, i, arr) => arr.findIndex(x => x.id === e.id) === i).filter(e => show[catOf(e)] && ((e.text || '') + ' ' + whoOf(e)).toLowerCase().includes(q)).sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
  $('sList').innerHTML = hits.length ? hits.slice(0, 80).map(e => {
    const d = parse(e.date);
    return `<li style="--c:${colorOfEv(e)}"><span class="bar"></span><div class="tx"><small>${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} (${DOW[d.getDay()]})${isMulti(e) ? ' ~ ' + parse(endOf(e)).getMonth() + 1 + '.' + parse(endOf(e)).getDate() : ''}${e.time ? ' ' + esc(e.time) : ''} · ${CAT[catOf(e)]}${whoOf(e) ? ' · ' + esc(whoOf(e)) : ''}</small><b>${esc(e.text)}</b></div><button class="go" data-go="${e.date}">보기</button></li>`;
  }).join('') : '<li class="empty">찾는 일정이 없어요</li>';
}
$('sIn').addEventListener('input', sRender);
$('sList').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (!b) return; $('sDlg').close(); jumpTo(b.dataset.go); openDay(b.dataset.go); });
$('searchBtn').addEventListener('click', () => { sPool = null; $('sIn').value = ''; sRender(); $('sDlg').showModal(); $('sIn').focus(); sLoad(); });

/* ---------- 오늘 ---------- */
function todayIcon() { $('todayNum').textContent = new Date().getDate(); }
todayIcon(); setInterval(todayIcon, 60000);
$('todayBtn').addEventListener('click', () => {
  const t = new Date(), ds = ymd(t);
  if (t.getMonth() === mCur.getMonth() && t.getFullYear() === mCur.getFullYear()) setSel(ds);
  else { const diff = (t.getFullYear() - mCur.getFullYear()) * 12 + t.getMonth() - mCur.getMonth(); if (Math.abs(diff) === 1) { sel = ds; goMonth(diff); } else jumpTo(ds); }
});
$('addPill').addEventListener('click', () => openAdd(sel));

/* ---------- 투표해 주세요 (앞으로 일주일) ---------- */
let upEvents = [], upVotes = new Map(), unUp = null, upReason = null, upOpen = true;
const NAG_KEY = 'jd-nag-hidden';
function watchUpcoming() {
  if (!store) return;
  if (unUp) unUp();
  const t = new Date(), s = ymd(t), e = ymd(addDays(t, 7));
  if (store.ensureSundays && !ensured.has('up' + s)) { ensured.add('up' + s); store.ensureSundays(s, e); }
  unUp = store.watchWeek(s, e, d => {
    upEvents = dropHosp([...(d.events || []), ...events.filter(x => !x.auto && isBig(x.text))]).filter((x, i, a) => a.findIndex(y => y.id === x.id) === i);
    upVotes = new Map();
    for (const v of d.votes || []) { if (!upVotes.has(v.event_id)) upVotes.set(v.event_id, []); upVotes.get(v.event_id).push(v); }
    if (!['nWho', 'nReason'].includes(document.activeElement?.id)) renderNag();
  });
}
function pendingVotes() {
  const name = voterName();
  return upEvents.filter(e => isVote(catOf(e)) && !(name && (upVotes.get(e.id) || []).some(v => v.voter === name)))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
}
function renderNag() {
  const list = pendingVotes(), box = $('nag');
  const hidden = (() => { try { return sessionStorage.getItem(NAG_KEY) === list.map(e => e.id).join(','); } catch { return false; } })();
  if (!list.length || hidden) { box.hidden = true; return; }
  box.hidden = false;
  const name = voterName();
  const items = upOpen ? list : list.slice(0, 1);
  box.innerHTML = `<div class="nh"><b>투표해 주세요</b><span>앞으로 일주일 · ${list.length}개</span>
      <button class="nt" id="nToggle" aria-expanded="${upOpen}">${upOpen ? '접기' : '펼치기'}</button><button class="x" id="nClose" aria-label="알림 닫기">×</button></div>`
    + (!me && upOpen ? `<div class="nwho"><input id="nWho" class="inp" maxlength="20" placeholder="투표할 이름" value="${esc(name)}" autocomplete="off"></div>` : '')
    + (upOpen ? items.map(e => {
      const d = parse(e.date), vs = upVotes.get(e.id) || [], y = vs.filter(v => v.choice === 'yes').length, n = vs.length - y;
      return `<div class="ni" style="--c:${colorOfEv(e)}"><div class="nt2"><small>${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})${e.time ? ' ' + esc(e.time) : ''} · ${CAT[catOf(e)]} · 참가 ${y} · 불참 ${n}</small><b>${esc(e.text)}</b></div>
        <div class="nb"><button class="yes" data-nv="${esc(e.id)}" data-ch="yes">참가</button><button class="no" data-nv="${esc(e.id)}" data-ch="no">불참</button></div>
        ${upReason === e.id ? `<div class="nr"><input id="nReason" class="inp" maxlength="100" placeholder="불참 이유 (선택)" enterkeyhint="done"><button class="btn pri" data-nno="${esc(e.id)}">불참으로 투표</button></div>` : ''}</div>`;
    }).join('') : `<button class="nmore" id="nToggle2">${esc(list[0].text)} 외 ${list.length - 1}개 · 펼쳐서 투표하기</button>`);
}
$('nag').addEventListener('input', e => { if (e.target.id === 'nWho' && saveOn()) lsSet(WHO_KEY, e.target.value.trim()); });
$('nag').addEventListener('click', async e => {
  if (e.target.closest('#nToggle, #nToggle2')) { upOpen = !upOpen; renderNag(); return; }
  if (e.target.closest('#nClose')) { try { sessionStorage.setItem(NAG_KEY, pendingVotes().map(x => x.id).join(',')); } catch {} renderNag(); return; }
  const nb = e.target.closest('[data-nno]');
  if (nb) { if (await sendVote(nb.dataset.nno, 'no', $('nReason')?.value || '', nb, $('nWho'))) { upReason = null; renderNag(); } return; }
  const b = e.target.closest('[data-nv]'); if (!b) return;
  if (b.dataset.ch === 'no') { upReason = upReason === b.dataset.nv ? null : b.dataset.nv; renderNag(); $('nReason')?.focus(); return; }
  if (await sendVote(b.dataset.nv, 'yes', '', b, $('nWho'))) { upReason = null; renderNag(); }
});
$('nag').addEventListener('keydown', e => { if (e.target.id === 'nReason' && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('nag').querySelector('[data-nno]')?.click(); } });

/* ---------- 새로고침 ---------- */
function reloadApp() { $('ptr').classList.add('go'); $('ptr').textContent = '새로고침 중…'; setTimeout(() => location.reload(), 120); }
$('refreshBtn').addEventListener('click', reloadApp);
// 화면을 아래로 당겼다 놓으면 새로고침
let pY = null, pX = 0, pD = 0;
document.addEventListener('touchstart', e => {
  if (document.querySelector('dialog[open]') || e.touches.length !== 1) { pY = null; return; }
  pY = e.touches[0].clientY; pX = e.touches[0].clientX; pD = 0;
}, { passive: true });
document.addEventListener('touchmove', e => {
  if (pY === null) return;
  const dy = e.touches[0].clientY - pY, dx = Math.abs(e.touches[0].clientX - pX);
  if (dx > Math.abs(dy) || dy < 0) { if (pD) { pD = 0; $('ptr').style.transform = ''; $('ptr').classList.remove('show'); } return; }
  pD = Math.min(dy, 140);
  $('ptr').classList.add('show');
  $('ptr').style.transform = `translate(-50%, ${pD * 0.6}px)`;
  $('ptr').textContent = pD > 90 ? '놓으면 새로고침' : '↓ 당겨서 새로고침';
}, { passive: true });
document.addEventListener('touchend', () => {
  if (pY !== null && pD > 90) reloadApp();
  else { $('ptr').classList.remove('show'); $('ptr').style.transform = ''; }
  pY = null; pD = 0;
});

/* ---------- 메뉴 ---------- */
function renderMenu() {
  $('mWho').textContent = me ? `${myInfo()?.name || ''}님으로 로그인됨` : '로그인하지 않아도 이름만 적고 일정을 넣을 수 있어요';
  $('mLogin').textContent = me ? '내 정보 · 로그아웃' : '로그인';
  let known = []; try { known = JSON.parse(localStorage.getItem('jd-groups') || '[]'); } catch {}
  known = [...new Set(['default', group, ...known])];
  $('mGroups').innerHTML = known.map(g => `<button class="mi grp ${g === group ? 'on' : ''}" data-grp="${esc(g)}">${g === group ? '● ' : '○ '}${esc(groupLabel(g))}${g === group ? ' <small>(지금)</small>' : ''}</button>`).join('');
  $('cCong').value = colors.cong; $('cVote').value = colors.vote; $('cSoccer').value = colors.soccer; $('cG60').value = colors.g60;
  const names = [...new Set([...members.map(m => m.name), ...events.filter(e => catOf(e) === 'mine').map(whoOf)].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  $('pcList').innerHTML = names.length ? names.map(n => `<div class="crow"><span class="lgt" style="background:${personColor(n)};border-radius:50%"></span><b>${esc(n)}</b><input type="color" data-pc="${esc(n)}" value="${personColor(n)}" aria-label="${esc(n)} 개인일정 색"></div>`).join('')
    : '<p class="fhint" style="padding:8px 6px">개인일정을 넣은 사람이 생기면 여기에 나와요.</p>';
}
$('menuBtn').addEventListener('click', () => { renderMenu(); $('menuDlg').showModal(); });
$('mGroups').addEventListener('click', e => {
  const b = e.target.closest('[data-grp]'); if (!b || b.dataset.grp === group) return;
  location.href = `${location.pathname}?g=${encodeURIComponent(b.dataset.grp)}`;
});
$('mLogin').addEventListener('click', () => { $('menuDlg').close(); openJoin(); });
$('mInvite').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}?g=${encodeURIComponent(group)}`;
  try { await navigator.clipboard.writeText(url); toast('초대 링크를 복사했어요'); } catch { prompt('이 링크를 공유하세요', url); }
});
const setColor = (k, v) => { colors[k] = v; lsSet(COLOR_KEY, JSON.stringify(colors)); applyColors(); rebuildIndex(); renderMonths(); };
$('cCong').addEventListener('input', e => setColor('cong', e.target.value));
$('cVote').addEventListener('input', e => setColor('vote', e.target.value));
$('cSoccer').addEventListener('input', e => setColor('soccer', e.target.value));
$('cG60').addEventListener('input', e => setColor('g60', e.target.value));
$('pcList').addEventListener('input', e => {
  const n = e.target.dataset.pc; if (!n) return;
  personOver[n] = e.target.value; lsSet(PC_KEY, JSON.stringify(personOver));
  e.target.parentElement.querySelector('.lgt').style.background = e.target.value;
  rebuildIndex(); renderMonths();
});
$('cReset').addEventListener('click', () => { personOver = {}; lsSet(PC_KEY, '{}'); colors = { ...DEF_COLORS }; lsSet(COLOR_KEY, JSON.stringify(colors)); renderMenu(); applyColors(); rebuildIndex(); renderMonths(); });

// 대화상자: 바깥 누르면 닫기, 닫기 버튼
document.querySelectorAll('dialog').forEach(d => {
  d.addEventListener('click', e => { if (e.target === d) d.close(); const c = e.target.closest('[data-close]'); if (c && d.contains(c)) d.close(); });
});

/* ---------- 로그인 ---------- */
function setSession(id, token) {
  session = id ? { id, token } : null; me = id || null;
  store.setToken(token || null);
  if (session) lsSet(SESS_KEY, JSON.stringify(session)); else lsDel(SESS_KEY);
  updatePill(); renderMenu(); watchRange(true); renderNag();
}
let joinMode = 'login';
function joinShow(mode) {
  joinMode = mode;
  const edit = mode === 'edit', isNew = mode === 'new', login = mode === 'login';
  $('joinT').textContent = edit ? '내 정보' : isNew ? '처음 등록' : '로그인';
  $('whoWrap').hidden = edit; $('newWrap').hidden = login; $('pw2Wrap').hidden = login; $('logout').hidden = !edit;
  $('jPwL').textContent = edit ? '새 비밀번호 (바꿀 때만 입력)' : isNew ? '비밀번호 (4자 이상)' : '비밀번호';
  $('jPw').autocomplete = login ? 'current-password' : 'new-password';
  $('jHint').textContent = login ? '처음 로그인이면 지금 입력한 비밀번호가 내 비밀번호로 정해져요. 한 번 로그인하면 이 기기에서 계속 로그인돼 있어요.' : isNew ? '이 비밀번호를 알아야 내 일정을 고칠 수 있어요.' : '';
  $('joinOk').textContent = edit ? '저장' : isNew ? '등록' : '로그인';
  $('jErr').textContent = '';
  syncUser();
}
const syncUser = () => { $('jUser').value = joinMode === 'login' ? (members.find(x => x.id === $('pick').value)?.name || '') : $('jName').value.trim(); };
function openJoin() {
  $('jPw').value = ''; $('jPw2').value = '';
  if (me) { $('jName').value = myInfo()?.name || ''; joinShow('edit'); }
  else {
    const last = lsGet(SESS_KEY + '-last');
    $('pick').innerHTML = '<option value="">이름을 고르세요</option>' + members.map(x => `<option value="${esc(x.id)}" ${x.id === last ? 'selected' : ''}>${esc(x.name)}</option>`).join('') + '<option value="__new">＋ 처음이에요 (새로 등록)</option>';
    if (!members.length) $('pick').value = '__new';
    $('jName').value = '';
    joinShow($('pick').value === '__new' ? 'new' : 'login');
  }
  renderInvite(); $('iIn').value = '';
  if (!$('joinDlg').open) $('joinDlg').showModal();
  if (joinMode === 'login') fillSaved();
}
$('pick').addEventListener('change', () => joinShow($('pick').value === '__new' ? 'new' : 'login'));
$('jName').addEventListener('input', syncUser);
async function fillSaved() {
  if (!window.PasswordCredential || !navigator.credentials) return;
  try {
    const c = await navigator.credentials.get({ password: true, mediation: 'optional' });
    if (!c || joinMode !== 'login' || !$('joinDlg').open) return;
    const m = members.find(x => x.name === c.id); if (!m) return;
    $('pick').value = m.id; syncUser(); $('jPw').value = c.password || '';
    $('jHint').textContent = '저장된 비밀번호를 채웠어요. 로그인을 누르세요.';
  } catch {}
}
async function savePw(name, pw) {
  if (!window.PasswordCredential || !navigator.credentials || !pw) return;
  try { await navigator.credentials.store(new PasswordCredential({ id: name, password: pw, name })); } catch {}
}
$('joinFrm').addEventListener('submit', async e => {
  e.preventDefault();
  const pw = $('jPw').value, pw2 = $('jPw2').value, say = m => { $('jErr').textContent = m; };
  $('joinOk').disabled = true;
  try {
    if (joinMode === 'login') {
      const id = $('pick').value; if (!id) return say('이름을 골라 주세요.');
      const token = await store.login(id, pw);
      lsSet(SESS_KEY + '-last', id); setSession(id, token); toast('로그인했어요');
      savePw(members.find(x => x.id === id)?.name, pw);
    } else if (joinMode === 'new') {
      const name = $('jName').value.trim(); if (!name) return say(ERR.NAME_EMPTY);
      if (pw.length < 4) return say(ERR.PW_SHORT);
      if (pw !== pw2) return say('비밀번호 확인이 달라요.');
      const r = await store.register({ name, org: '', room: '', st: null, en: null, pw });
      lsSet(SESS_KEY + '-last', r.id); setSession(r.id, r.token); toast('등록했어요'); savePw(name, pw);
    } else {
      const name = $('jName').value.trim(); if (!name) return say(ERR.NAME_EMPTY);
      if (pw && pw.length < 4) return say(ERR.PW_SHORT);
      if (pw && pw !== pw2) return say('새 비밀번호 확인이 달라요.');
      const m = myInfo() || {};
      await store.saveMember({ name, org: m.org || '', room: m.room || '', st: m.st || null, en: m.en || null, newPw: pw || null });
      toast(pw ? '저장했어요 (비밀번호 변경됨)' : '저장했어요'); if (pw) savePw(name, pw);
    }
    $('joinDlg').close();
  } catch (x) {
    if (x.code === 'SESSION_INVALID') { setSession(null); openJoin(); }
    say(x.message);
  } finally { $('joinOk').disabled = false; }
});
/* ---------- 초대 코드 ---------- */
const codeOf = g => (g === 'default' ? '기본' : g);
const inviteUrl = () => `${location.origin}${location.pathname}?g=${encodeURIComponent(group)}`;
function renderInvite() { $('iCode').textContent = codeOf(group); $('iErr').textContent = ''; }
$('iCopy').addEventListener('click', async () => {
  const text = codeOf(group);
  try { await navigator.clipboard.writeText(text); toast('초대 코드를 복사했어요'); }
  catch { prompt('이 초대 코드를 복사하세요', text); }
});
$('iShare').addEventListener('click', async () => {
  const text = `주덕회중계획표 초대 코드: ${codeOf(group)}\n아래 링크를 누르거나, 앱의 로그인 창 '초대 코드로 들어가기'에 코드를 넣으세요.`;
  try {
    if (navigator.share) { await navigator.share({ title: '주덕회중계획표 초대', text, url: inviteUrl() }); return; }
    await navigator.clipboard.writeText(text + '\n' + inviteUrl()); toast('초대 코드와 링크를 복사했어요');
  } catch (x) { if (x?.name !== 'AbortError') prompt('이 내용을 공유하세요', text + '\n' + inviteUrl()); }
});
function joinByCode() {
  let v = $('iIn').value.trim();
  try { if (/^https?:/.test(v)) v = new URL(v).searchParams.get('g') || ''; } catch {}
  if (v === '기본') v = 'default';
  const g = cleanG(v);
  if (!g) { $('iErr').textContent = '초대 코드를 넣어 주세요. (한글·영문·숫자·-·_ 만 돼요)'; $('iIn').focus(); return; }
  if (g === group) { $('iErr').textContent = '지금 보고 있는 달력이에요.'; return; }
  location.href = `${location.pathname}?g=${encodeURIComponent(g)}`;
}
$('iGo').addEventListener('click', joinByCode);
$('iIn').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); joinByCode(); } });

$('logout').addEventListener('click', async () => { await store.logout(); setSession(null); $('joinDlg').close(); toast('로그아웃했어요'); });
$('joinCancel').addEventListener('click', () => $('joinDlg').close());
$('joinX').addEventListener('click', () => $('joinDlg').close());

/* ---------- 시작 ---------- */
$('appName').textContent = group === 'default' ? '주덕회중계획표' : `주덕회중계획표 · ${group}`;
applyColors();
const configured = !!(SUPABASE_URL && SUPABASE_KEY);
try {
  store = configured ? await supabaseStore(SUPABASE_URL, SUPABASE_KEY) : localStore();
  if (!configured) banner('로컬 모드: 이 브라우저에만 저장되고 다른 사람과 공유되지 않아요.');
} catch (x) {
  banner('서버 연결 실패: ' + x.message + ' (지금은 로컬 모드로 실행 중)', true);
  store = localStore();
}
store.setToken(session?.token || null);
if (store.version) store.version().then(v => { if ((+v || 0) < 12) banner('서버 설정이 최신이 아니에요. Supabase SQL Editor에서 supabase.sql 전체를 다시 실행한 뒤 ↻ 새로고침해 주세요.', true, true); });
renderMonths(); center();
requestAnimationFrame(center);
watchRange();
watchUpcoming();
let first = true;
store.watchMembers(list => {
  members = list.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
  if (first) { first = false; if (me && !members.some(m => m.id === me)) setSession(null); }
  renderMenu(); updatePill(); renderNag();
});

// 앱으로 설치할 수 있게 (휴대폰 홈 화면에 추가)
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
