// A01 Studio Offline-Resilient Asset Cache Service Worker (scope: /a01/studio/)
// Cache-First for content-hashed & ?v= versioned 3D GLBs, PBR WebP textures, JS/CSS bundles;
// Network-First for HTML navigation so fresh deploys activate immediately.
const CACHE_NAME = 'a01-studio-assets-v1';
const HEX_HASHED_ASSET_RE = /^(\/a01\/studio\/assets\/.+?)\.[0-9a-f]{8,}(\.(?:js|css))$/i;
const CACHEABLE_PATH_RE = /^\/a01\/studio\/(?:assets|schemes)\//i;
const SWR_PATHS = new Set([
  '/a01/studio/schemes/index.json',
  '/a01/studio/assets/studio-mark.svg',
]);

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

async function pruneOldVersionedEntries(cache, targetUrl) {
  try {
    const keys = await cache.keys();
    const targetPath = targetUrl.pathname;
    const targetHref = targetUrl.href;
    const targetHexMatch = targetPath.match(HEX_HASHED_ASSET_RE);
    await Promise.all(
      keys
        .filter((req) => {
          try {
            const u = new URL(req.url);
            if (u.href === targetHref) return false;
            if (u.pathname === targetPath) return true;
            if (targetHexMatch) {
              const m = u.pathname.match(HEX_HASHED_ASSET_RE);
              return Boolean(m && m[1] === targetHexMatch[1] && m[2] === targetHexMatch[2]);
            }
            return false;
          } catch {
            return false;
          }
        })
        .map((req) => cache.delete(req))
    );
  } catch {
    // ignore cleanup failures
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/a01/studio/sw.js') return;

  const isVersionedAsset =
    CACHEABLE_PATH_RE.test(url.pathname) &&
    (url.searchParams.has('v') || HEX_HASHED_ASSET_RE.test(url.pathname));

  if (isVersionedAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const resp = await fetch(req);
        if (resp && resp.ok && resp.type === 'basic') {
          const clone = resp.clone();
          event.waitUntil(
            cache.put(req, clone).then(() => pruneOldVersionedEntries(cache, url))
          );
        }
        return resp;
      })
    );
    return;
  }

  if (SWR_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((resp) => {
            if (resp && resp.ok && resp.type === 'basic') {
              cache.put(req, resp.clone());
            }
            return resp;
          })
          .catch(() => cached);
        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        return networkPromise;
      })
    );
    return;
  }

  const isNavigation =
    req.mode === 'navigate' ||
    url.pathname === '/a01/studio/' ||
    url.pathname === '/a01/studio/index.html';

  if (isNavigation) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.ok && resp.type === 'basic') {
            const clone = resp.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)));
          }
          return resp;
        })
        .catch(() => caches.match(req))
    );
  }
});
