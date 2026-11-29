// 앱으로 설치되게 하고, 인터넷이 끊겨도 마지막 화면은 열리도록 (네트워크 우선, 실패하면 저장본)
const CACHE = 'jd-calendar-v2';
const FILES = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const req = e.request;
  // 우리 사이트 파일만 (Supabase 같은 다른 곳 요청은 건드리지 않음)
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // 인터넷이 되면 항상 서버에 새 버전이 있는지 확인 (옛날 화면이 남지 않게)
  e.respondWith(fetch(req, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return r;
  }).catch(() => caches.match(req).then(m => m || caches.match('./'))));
});
