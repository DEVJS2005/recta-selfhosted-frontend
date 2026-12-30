// Service-worker security tests (node scripts/test-service-worker.mjs).
// Loads public/sw.js in a vm with mocked SW globals and asserts the
// allowlist invariant: authenticated/API requests are never intercepted
// (no respondWith) and never cached; only scope static assets and the
// navigation shell are cached. Also covers install-time shell
// precaching under a subpath scope (/recta/).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ORIGIN = 'https://host.example';
const SCOPE = `${ORIGIN}/recta/`;

function loadWorker() {
  const listeners = {};
  const stores = new Map(); // cacheName -> Map(url -> response)
  const putCalls = [];
  const addCalls = [];
  const makeCache = (name) => ({
    add: async (url) => { addCalls.push(String(url)); stores.get(name).set(String(url), { status: 200 }); },
    put: async (req, res) => {
      const key = typeof req === 'string' ? req : req.url;
      putCalls.push(key);
      stores.get(name).set(key, res);
    },
    match: async (req) => stores.get(name).get(typeof req === 'string' ? req : req.url),
  });
  const caches = {
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return makeCache(name);
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (req) => {
      for (const store of stores.values()) {
        const hit = store.get(typeof req === 'string' ? req : req.url);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const self = {
    registration: { scope: SCOPE },
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => {},
    clients: { claim: async () => {} },
  };
  const shellHtml = [
    '<script type="module" src="/recta/assets/index-abc.js"></script>',
    '<link rel="stylesheet" href="/recta/assets/index-abc.css">',
    '<link rel="manifest" href="/recta/site.webmanifest">',
    // Must NOT be precached: API-looking, cross-origin, outside scope.
    '<script src="/recta/api/evil.js"></script>',
    '<script src="https://other.example/app.js"></script>',
    '<script src="/other/assets/app.js"></script>',
  ].join('');
  const fetchMock = async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    if (url.endsWith('/precache-manifest.json')) {
      return {
        status: 200,
        ok: true,
        type: 'basic',
        headers: { get: (h) => (h === 'content-type' ? 'application/json' : null) },
        clone() { return this; },
        json: async () => ({
          version: 'test',
          files: [
            'assets/Transactions-xyz.js', // lazy route chunk: precache
            'assets/index-abc.css',
            '../api/evil.js', // escapes scope / API: must be filtered
            'https://other.example/app.js', // cross-origin: filtered
            'theme-init.js', // not a hashed asset: filtered here
          ],
        }),
        url,
      };
    }
    return {
      status: 200,
      ok: true,
      type: 'basic',
      headers: { get: (h) => (h === 'content-type' ? 'text/html' : null) },
      clone() { return this; },
      text: async () => shellHtml,
      url,
    };
  };
  const sandbox = { self, caches, fetch: fetchMock, URL, console, Response };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), sandbox);
  return { listeners, stores, putCalls, addCalls };
}

const req = (url, opts = {}) => ({
  url,
  method: opts.method || 'GET',
  mode: opts.mode || 'cors',
  headers: { get: (h) => (h.toLowerCase() === 'authorization' ? opts.auth || null : null) },
});

async function fireFetch(listeners, request) {
  let responded = null;
  listeners.fetch({ request, respondWith: (p) => { responded = p; } });
  if (responded) await responded;
  // let background cache.put settle
  await new Promise((r) => setTimeout(r, 0));
  return responded !== null;
}

const { listeners, stores, putCalls, addCalls } = loadWorker();

// Install precaches the shell and its hashed assets inside the scope,
// so the PWA opens offline after the first visit.
let installation;
listeners.install({ waitUntil: (p) => { installation = p; } });
await installation;
assert.ok(addCalls.includes(`${SCOPE}assets/index-abc.js`));
assert.ok(addCalls.includes(`${SCOPE}assets/index-abc.css`));
assert.ok(addCalls.includes(`${SCOPE}site.webmanifest`));
assert.ok(addCalls.includes(`${SCOPE}android-chrome-512x512.png`));
assert.ok(
  addCalls.includes(`${SCOPE}assets/Transactions-xyz.js`),
  'lazy route chunks from the precache manifest must be precached'
);
assert.ok(addCalls.every((u) => u.startsWith(SCOPE)), 'precache must stay inside the scope');
assert.ok(addCalls.every((u) => !u.includes('/api/')), 'precache must never include API URLs');
assert.ok(
  [...stores.values()].some((store) => store.has(`${SCOPE}index.html`)),
  'shell HTML must be precached'
);

// Authenticated API under the subpath scope: never intercepted.
assert.equal(await fireFetch(listeners, req(`${SCOPE}api/transactions`, { auth: 'Bearer x' })), false);
// API without visible auth header (cookie/other): still never intercepted.
assert.equal(await fireFetch(listeners, req(`${SCOPE}api/accounts`)), false);
// Origin-root API (base mismatch case): never intercepted.
assert.equal(await fireFetch(listeners, req(`${ORIGIN}/api/transactions`)), false);
// Any authorized request, even asset-looking: never intercepted.
assert.equal(await fireFetch(listeners, req(`${SCOPE}assets/app.js`, { auth: 'Bearer x' })), false);
// Non-GET and cross-origin: untouched.
assert.equal(await fireFetch(listeners, req(`${SCOPE}assets/app.js`, { method: 'POST' })), false);
assert.equal(await fireFetch(listeners, req('https://other.example/assets/app.js')), false);
// Unknown same-origin JSON/extensionless: network only, not cached.
assert.equal(await fireFetch(listeners, req(`${SCOPE}data.json`)), false);
assert.equal(await fireFetch(listeners, req(`${SCOPE}users/me`)), false);
// Static asset inside scope: intercepted and cached.
assert.equal(await fireFetch(listeners, req(`${SCOPE}assets/app-abc.js`)), true);
assert.ok(putCalls.some((u) => u.endsWith('/recta/assets/app-abc.js')));
// Static-looking asset outside scope (another app on the origin): untouched.
assert.equal(await fireFetch(listeners, req(`${ORIGIN}/other/assets/app.js`)), false);
// Stable-name static file: intercepted (network-first) and cached.
assert.equal(await fireFetch(listeners, req(`${SCOPE}theme-init.js`)), true);
assert.ok(putCalls.some((u) => u.endsWith('/recta/theme-init.js')));
// Navigation inside scope: intercepted; only the shell URL is cached.
assert.equal(await fireFetch(listeners, req(`${SCOPE}dashboard`, { mode: 'navigate' })), true);
assert.ok(putCalls.every((u) => !u.includes('/api/')), 'no API URL may be cached');

// Activate purges legacy caches (incl. API responses cached by old worker).
stores.set('recta-0.7.0-beta', new Map([[`${SCOPE}api/transactions`, {}]]));
let activation;
listeners.activate({ waitUntil: (p) => { activation = p; } });
await activation;
assert.equal(stores.has('recta-0.7.0-beta'), false);

// CLEAR_CACHES message drops everything (logout/401 path).
let cleared;
listeners.message({ data: { type: 'CLEAR_CACHES' }, waitUntil: (p) => { cleared = p; } });
await cleared;
assert.equal(stores.size, 0);

console.log('service worker security checks passed');
