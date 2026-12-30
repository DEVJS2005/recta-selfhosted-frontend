// Recta service worker: cache ONLY the static app shell.
//
// Security invariant: authenticated/API traffic is never intercepted and
// never written to Cache Storage. The previous worker denylisted a few
// '/app/...' paths while the real API lives under '<scope>api/...' (or
// '/api/...' at the origin root), so authenticated GET responses fell
// through to the network-first branch and were cached on disk. The
// offline transaction queue lives in IndexedDB (the page owns it); this
// worker never reads, caches or replays API requests.
//
// Strategy is an allowlist instead:
//   - requests with an Authorization header: untouched (network only)
//   - API paths (scope-relative or origin-root): untouched
//   - cross-origin / non-GET: untouched
//   - install: precache the shell (index.html + the hashed JS/CSS it
//     references + manifest/icons), so the installed PWA actually opens
//     offline after the first visit instead of serving HTML whose
//     assets were never cached
//   - hashed build assets (<scope>assets/...): cache-first (immutable)
//   - other same-origin static files in scope: network-first, cache
//     fallback (they have stable names, e.g. theme-init.js, icons and
//     the manifest, so cache-first would serve them stale until a
//     version bump)
//   - navigations inside the scope: network-first, shell fallback offline
//   - everything else: untouched (network only, never cached)
const CACHE_NAME = 'recta-v4';
const SCOPE_URL = new URL(self.registration.scope);
const SCOPE_PATH = SCOPE_URL.pathname.endsWith('/')
  ? SCOPE_URL.pathname
  : `${SCOPE_URL.pathname}/`;
const INDEX_URL = new URL('index.html', SCOPE_URL).href;
const STATIC_ASSET_RE = /\.(?:js|css|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|eot|webmanifest)$/i;
// Shell files not referenced with a cacheable extension from index.html
// (or referenced only from the manifest), resolved inside the scope so
// a /recta/ deploy precaches /recta/... and never the origin root.
const SHELL_EXTRAS = [
  'site.webmanifest',
  'theme-init.js',
  'favicon.ico',
  'favicon-16x16.png',
  'favicon-32x32.png',
  'apple-touch-icon.png',
  'android-chrome-192x192.png',
  'android-chrome-512x512.png',
];

const isApiPath = (pathname) =>
  pathname === '/api' ||
  pathname.startsWith('/api/') ||
  pathname === `${SCOPE_PATH}api` ||
  pathname.startsWith(`${SCOPE_PATH}api/`);

const hasAuthorization = (request) => {
  try {
    return Boolean(request.headers && request.headers.get('authorization'));
  } catch {
    return true; // fail closed: treat unreadable headers as authenticated
  }
};

const isCacheableStaticUrl = (url) =>
  url.origin === self.location.origin &&
  url.pathname.startsWith(SCOPE_PATH) &&
  !isApiPath(url.pathname) &&
  STATIC_ASSET_RE.test(url.pathname);

const isCacheableStaticAsset = (request, url) =>
  isCacheableStaticUrl(url) && !hasAuthorization(request);

const isCacheableResponse = (response) =>
  response &&
  response.status === 200 &&
  response.type === 'basic' &&
  !response.headers.get('set-cookie');

const putInCache = (request, response) => {
  const copy = response.clone();
  return caches
    .open(CACHE_NAME)
    .then((cache) => cache.put(request, copy))
    .catch(() => undefined);
};

// Extract same-scope static asset URLs from the shell HTML. Only URLs
// passing the same allowlist as the fetch handler are precached, so a
// stray absolute or API-looking reference in the HTML cannot pull
// authenticated or cross-origin content into Cache Storage.
const shellAssetUrls = (html) => {
  const urls = new Set(SHELL_EXTRAS.map((path) => new URL(path, SCOPE_URL).href));
  const attrRe = /(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = attrRe.exec(html)) !== null) {
    try {
      const url = new URL(match[1], SCOPE_URL);
      if (isCacheableStaticUrl(url)) urls.add(url.href);
    } catch {
      // Unparseable reference: skip it, never guess.
    }
  }
  return [...urls];
};

// Build-generated list of hashed assets (lazy route chunks included).
// Optional: older deploys without it fall back to the shell references.
// The SPA fallback may answer this URL with index.html, so only a real
// JSON response is trusted, and every entry still has to pass the
// static-asset allowlist inside the scope.
const precacheManifestUrls = async () => {
  try {
    const response = await fetch(new URL('precache-manifest.json', SCOPE_URL).href);
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !contentType.includes('json')) return [];
    const data = await response.json();
    if (!data || !Array.isArray(data.files)) return [];
    const urls = [];
    for (const file of data.files) {
      if (typeof file !== 'string') continue;
      try {
        const url = new URL(file, SCOPE_URL);
        if (
          isCacheableStaticUrl(url) &&
          url.pathname.startsWith(`${SCOPE_PATH}assets/`)
        ) {
          urls.push(url.href);
        }
      } catch {
        // Skip unparseable entries.
      }
    }
    return urls;
  } catch {
    return [];
  }
};

const precacheShell = async () => {
  const cache = await caches.open(CACHE_NAME);
  const response = await fetch(INDEX_URL);
  if (!isCacheableResponse(response)) return;
  const html = await response.clone().text();
  await cache.put(INDEX_URL, response);
  const urls = new Set([...shellAssetUrls(html), ...(await precacheManifestUrls())]);
  // Individual adds: one missing icon must not fail the whole precache.
  await Promise.all(
    [...urls].map((url) => cache.add(url).catch(() => undefined))
  );
};

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().catch(() => undefined));
  self.skipWaiting();
});

// Activate: drop every cache from older workers. This is what purges API
// responses cached by the previous denylist worker after an upgrade.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

// The page clears Cache Storage itself on logout/401; this message lets it
// also ask the worker (e.g. from another tab) to drop everything. Note
// this deliberately does not touch IndexedDB: queued offline
// transactions are owner-scoped page data, not cached API responses.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'CLEAR_CACHES') {
    event.waitUntil(
      caches.keys().then((names) => Promise.all(names.map((name) => caches.delete(name))))
    );
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept authenticated or API traffic: no respondWith means the
  // browser goes straight to the network and nothing is cached.
  if (hasAuthorization(request) || isApiPath(url.pathname)) return;
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate' && url.pathname.startsWith(SCOPE_PATH)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (
            isCacheableResponse(response) &&
            (response.headers.get('content-type') || '').includes('text/html')
          ) {
            putInCache(INDEX_URL, response);
          }
          return response;
        })
        .catch(async () => {
          const shell = await caches.match(INDEX_URL);
          if (shell) return shell;
          // No shell cached yet (first visit went offline mid-install):
          // answer explicitly instead of resolving respondWith with
          // undefined, which the browser reports as a network error.
          return new Response('Recta offline: abra o app uma vez com conexão.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        })
    );
    return;
  }

  if (isCacheableStaticAsset(request, url)) {
    const isHashedBuildAsset = url.pathname.startsWith(`${SCOPE_PATH}assets/`);
    if (isHashedBuildAsset) {
      event.respondWith(
        caches.match(request).then(
          (cached) =>
            cached ||
            fetch(request).then((response) => {
              if (isCacheableResponse(response)) putInCache(request, response);
              return response;
            })
        )
      );
    } else {
      // Stable-name static file: prefer the network so updates land
      // without a version bump, fall back to the cached copy offline.
      event.respondWith(
        fetch(request)
          .then((response) => {
            if (isCacheableResponse(response)) putInCache(request, response);
            return response;
          })
          .catch(async () => {
            const cached = await caches.match(request);
            if (cached) return cached;
            throw new Error('offline and not cached');
          })
      );
    }
  }
  // Everything else: untouched, network only, never cached.
});
