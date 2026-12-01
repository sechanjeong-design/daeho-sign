// PDF 전자결재 - 서비스 워커 (앱 파일 캐시: 인터넷이 느릴 때 빨리 열리도록)
// 결재 데이터(서버 요청)는 저장하지 않습니다.
const VERSION = 'v2.0.1';           // 앱 파일을 고치면 이 값과 index.html·app.js의 ?v= 값을 함께 올려 주세요
const APP_CACHE = 'ea-app-' + VERSION;
const ASSETS = [
  './', './index.html', './app.js', './core.js', './config.js', './manifest.webmanifest',
  './vendor/pdf.min.mjs', './vendor/pdf.worker.min.mjs', './vendor/pdf-lib.min.js',
  './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP_CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== APP_CACHE) await caches.delete(k);   // 이전 버전·이전 앱 캐시 정리
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;   // 서버 요청은 건드리지 않음
  e.respondWith(url.pathname.includes('/vendor/') ? cacheFirst(req) : networkFirst(req));
});

async function networkFirst(req) {
  const c = await caches.open(APP_CACHE);
  try {
    const res = await fetch(req);
    if (res.ok && !new URL(req.url).search) c.put(req, res.clone());
    return res;
  } catch {
    return (await c.match(req, { ignoreSearch: true })) || (await c.match('./index.html')) || Response.error();
  }
}

async function cacheFirst(req) {
  const c = await caches.open(APP_CACHE);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) c.put(req, res.clone());
  return res;
}
