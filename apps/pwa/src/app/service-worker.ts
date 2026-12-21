const CACHE_PREFIX = 'home-health-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v2`;
const APP_SHELL = [
  '/', '/index.html', '/manifest.webmanifest', '/icons/app-icon.svg', '/icons/app-icon-monochrome.svg',
  '/icons/jade-180.png', '/icons/jade-192.png', '/icons/jade-512.png',
] as const;
const apiPrefix = '/api/v1/';
const hashedAsset = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.(?:css|js|mjs|woff2?|png|svg)$/;

type ExtendableEvent = Event & { waitUntil(promise: Promise<unknown>): void };
type FetchEvent = Event & { request: Request; respondWith(response: Promise<Response>): void };
type ServiceWorkerScope = {
  location: Location;
  clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
};

const worker = globalThis as unknown as ServiceWorkerScope;

async function cacheShell(): Promise<void> {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(APP_SHELL.map(path => new Request(path, { cache: 'reload' })));
}

async function cacheFirst(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function navigation(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put('/index.html', response.clone());
    return response;
  } catch {
    return (await cache.match('/index.html')) ?? (await cache.match('/')) ?? Response.error();
  }
}

worker.addEventListener('install', event => {
  event.waitUntil(cacheShell().then(() => worker.skipWaiting()));
});

worker.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(names => Promise.all(names.filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME).map(name => caches.delete(name))))
      .then(() => worker.clients.claim()),
  );
});

worker.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  // A direct APK navigation must never replace the cached chat shell.
  if (url.origin !== worker.location.origin || url.pathname.startsWith('/downloads/')) return;
  if (url.pathname.startsWith(apiPrefix)) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate') {
    event.respondWith(navigation(request));
    return;
  }
  if (APP_SHELL.includes(url.pathname as (typeof APP_SHELL)[number]) || hashedAsset.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
  }
});
