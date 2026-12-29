// 安保消防队巡视页 Service Worker（2026-12-29 v20261236 根治更新慢）
// 策略：
// - /api/ 永不缓存，云端分工永远走网络实时数据。
// - 页面导航 / index.html / manifest：网络优先，有网永远拿最新版并回写缓存；
//   断网才用缓存（离线打卡不受影响，记录在 IndexedDB 不在缓存里）。
// - 标准照片 /photos/ 与图标 /icons/：缓存优先（文件名稳定、内容不变；换图改文件名）。
// - sw.js 本身靠 _headers 的 no-cache + 注册时 updateViaCache:'none' 保证每次打开都查新版；
//   新 SW install 后 skipWaiting、activate 后 clients.claim 立即接管，不等旧页面关闭。
// - 缓存分两个：shell 随版本升版清理；assets 存照片/图标跨版本保留，旧缓存里的照片先迁移再删。
const SHELL_CACHE = 'patrol-shell-v3-20261236';
const ASSET_CACHE = 'patrol-assets-v1';
const SHELL = ['./', './index.html', './manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL_CACHE)
      .then((c) => Promise.allSettled(SHELL.map((u) =>
        // 强制绕过 HTTP 缓存拿最新版，避免把旧 index 预缓存进新缓存
        fetch(new Request(u, { cache: 'reload' })).then((r) => { if (r && r.ok) return c.put(u, r); })
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const assets = await caches.open(ASSET_CACHE);
    for (const k of keys) {
      if (k === SHELL_CACHE || k === ASSET_CACHE) continue;
      // 迁移旧缓存里的照片/图标，避免队员重新下载整线标准图
      try {
        const old = await caches.open(k);
        for (const req of await old.keys()) {
          const p = new URL(req.url).pathname;
          if (p.includes('/photos/') || p.includes('/icons/')) {
            if (!(await assets.match(req))) {
              const hit = await old.match(req);
              if (hit) await assets.put(req, hit);
            }
          }
        }
      } catch (err) { /* 迁移失败不阻塞接管，照片会按需重下 */ }
      await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

function isImmutableAsset(url) {
  return url.pathname.includes('/photos/') || url.pathname.includes('/icons/');
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/api/')) return; // 云端接口不缓存
  if (url.pathname.endsWith('/sw.js')) return; // SW 本身永不缓存

  if (isImmutableAsset(url)) {
    // 照片/图标：缓存优先，命中直接返回；未命中下载后存 assets 缓存
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((r) => {
        if (r && r.ok) {
          const cp = r.clone();
          caches.open(ASSET_CACHE).then((c) => c.put(req, cp));
        }
        return r;
      }))
    );
    return;
  }

  // 导航 / index.html / manifest 等：网络优先
  e.respondWith(
    fetch(req).then((r) => {
      if (r && r.ok) {
        const cp = r.clone();
        caches.open(SHELL_CACHE).then((c) => c.put(req, cp));
      }
      return r;
    }).catch(() =>
      // 断网：用缓存，导航兜底回缓存的 index.html
      caches.match(req).then((hit) => hit || caches.match('./index.html'))
    )
  );
});
