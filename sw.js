// 安保消防队巡视页 Service Worker（预览版 2026-12-25）
// 策略：
// - /api/ 永不缓存，云端分工永远走网络实时数据。
// - 页面导航与 manifest：cache-first + 后台更新（stale-while-revalidate）
//   重复打开先秒开缓存版，后台拉新版，下次打开生效；首次无缓存走网络。
// - 标准照片 /photos/ 与图标 /icons/：cache-first（文件名稳定、内容不变；
//   换图请改文件名或升 CACHE 版本号），打开过的线路照片之后离线也能看。
// 发布新版时必须升 CACHE 版本号，旧缓存会在 activate 时清掉。
const CACHE = 'patrol-shell-v2-20261225';
const SHELL = ['./', './index.html', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isImmutableAsset(url) {
  return url.pathname.includes('/photos/') || url.pathname.includes('/icons/');
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.includes('/api/')) return; // 云端接口不缓存

  if (isImmutableAsset(url)) {
    // 照片/图标：缓存优先，命中直接返回不再走网络；未命中下载后存缓存
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((r) => {
        if (r && r.ok) {
          const cp = r.clone();
          caches.open(CACHE).then((c) => c.put(req, cp));
        }
        return r;
      }))
    );
    return;
  }

  // 导航与其它同源 GET：cache-first + 后台更新
  e.respondWith(
    caches.match(req).then((hit) => {
      const network = fetch(req).then((r) => {
        if (r && r.ok) {
          const cp = r.clone();
          caches.open(CACHE).then((c) => c.put(req, cp));
        }
        return r;
      }).catch(() => hit || caches.match('./index.html'));
      // 有缓存先返回缓存（秒开），后台更新下次生效；无缓存等网络
      return hit || network;
    })
  );
});
