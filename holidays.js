// 음력 날짜와 한국 공휴일 (대체공휴일 포함) 계산

const pad = n => String(n).padStart(2, '0');
const key = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const keyOf = dt => key(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());

let fmt = null;
try { fmt = new Intl.DateTimeFormat('en-u-ca-chinese', { month: 'numeric', day: 'numeric' }); } catch {}

// 음력 { m, d, leap }  (지원 안 되는 브라우저면 null)
export function lunar(dt) {
  if (!fmt) return null;
  try {
    const p = fmt.formatToParts(dt);
    const mp = p.find(x => x.type === 'month')?.value || '', dp = p.find(x => x.type === 'day')?.value || '';
    const m = parseInt(mp, 10), d = parseInt(dp, 10);
    if (!m || !d) return null;
    return { m, d, leap: /\D/.test(mp) };
  } catch { return null; }
}

// 해마다 한 번 계산해서 저장
const cache = new Map();

// 선거일 등 그해에만 쉬는 날
const EXTRA = {
  '2026-06-03': '지방선거일',
  '2028-04-12': '국회의원선거일',
  '2030-06-03': '대통령선거일',
};

export function holidaysOf(y) {
  if (cache.has(y)) return cache.get(y);
  const h = new Map(); // 'YYYY-MM-DD' -> 이름
  const add = (k, name) => { h.set(k, h.has(k) ? h.get(k) + ' · ' + name : name); };

  // 양력 고정
  const fixed = [[1, 1, '신정'], [3, 1, '삼일절'], [5, 1, '노동절'], [5, 5, '어린이날'], [6, 6, '현충일'],
    [8, 15, '광복절'], [10, 3, '개천절'], [10, 9, '한글날'], [12, 25, '성탄절']];
  for (const [m, d, n] of fixed) add(key(y, m, d), n);

  // 음력 (설날·부처님오신날·추석): 그해 날짜를 훑어서 찾기
  const seol = [], chuseok = [];
  let buddha = null;
  const start = new Date(y, 0, 1);
  for (let i = 0; i < 366; i++) {
    const dt = new Date(y, 0, 1 + i); if (dt.getFullYear() !== y) break;
    const l = lunar(dt); if (!l || l.leap) continue;
    if (l.m === 1 && l.d === 1) {
      const prev = new Date(dt); prev.setDate(dt.getDate() - 1);
      const next = new Date(dt); next.setDate(dt.getDate() + 1);
      seol.push(prev, dt, next);
    }
    if (l.m === 4 && l.d === 8) buddha = dt;
    if (l.m === 8 && l.d === 15) {
      const prev = new Date(dt); prev.setDate(dt.getDate() - 1);
      const next = new Date(dt); next.setDate(dt.getDate() + 1);
      chuseok.push(prev, dt, next);
    }
  }
  void start;
  seol.forEach((dt, i) => add(keyOf(dt), i === 1 ? '설날' : '설날 연휴'));
  chuseok.forEach((dt, i) => add(keyOf(dt), i === 1 ? '추석' : '추석 연휴'));
  if (buddha) add(keyOf(buddha), '부처님오신날');
  for (const [k, n] of Object.entries(EXTRA)) if (k.startsWith(y + '-')) add(k, n);

  // 대체공휴일
  const isOff = dt => h.has(keyOf(dt)) || dt.getDay() === 0;
  const nextWeekday = dt => { const x = new Date(dt); do { x.setDate(x.getDate() + 1); } while (isOff(x) || x.getDay() === 6); return x; };
  // 설·추석: 연휴가 일요일 또는 다른 공휴일과 겹치면
  for (const group of [seol, chuseok]) {
    if (!group.length) continue;
    const overlap = group.some(dt => dt.getDay() === 0) ||
      group.some(dt => (h.get(keyOf(dt)) || '').includes(' · '));
    if (overlap) add(keyOf(nextWeekday(group[group.length - 1])), '대체공휴일');
  }
  // 그 밖의 공휴일: 토·일 또는 다른 공휴일과 겹치면
  const subs = [[3, 1], [5, 1], [5, 5], [8, 15], [10, 3], [10, 9], [12, 25]].map(([m, d]) => new Date(y, m - 1, d));
  if (buddha) subs.push(buddha);
  for (const dt of subs) {
    const k = keyOf(dt), wd = dt.getDay();
    if (wd === 0 || wd === 6 || (h.get(k) || '').includes(' · ')) add(keyOf(nextWeekday(dt)), '대체공휴일');
  }

  cache.set(y, h);
  return h;
}

export const holidayName = dt => holidaysOf(dt.getFullYear()).get(keyOf(dt)) || '';
