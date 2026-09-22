import { safeNotification } from './notification-payload';

const CACHE_PREFIX = 'home-health-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const APP_SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icons/app-icon.svg'] as const;
const apiPrefix = '/api/v1/';
const hashedAsset = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.(?:css|js|mjs|woff2?|png|svg)$/;

type ExtendableEvent = Event & { waitUntil(promise: Promise<unknown>): void };
type FetchEvent = Event & { request: Request; respondWith(response: Promise<Response>): void };
type PushEvent = ExtendableEvent & { data?: { json(): unknown } };
type NotificationClickEvent = ExtendableEvent & { notification: Notification & { data?: unknown } };
type ServiceWorkerWindowClient={focus():Promise<ServiceWorkerWindowClient>;navigate(url:string):Promise<ServiceWorkerWindowClient|null>};
type ServiceWorkerScope = {
  location: Location;
  registration:ServiceWorkerRegistration;
  clients: { claim(): Promise<void>;matchAll(options:{type:'window';includeUncontrolled:true}):Promise<readonly ServiceWorkerWindowClient[]>;openWindow(url:string):Promise<ServiceWorkerWindowClient|null> };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
  addEventListener(type:'push',listener:(event:PushEvent)=>void):void;
  addEventListener(type:'notificationclick',listener:(event:NotificationClickEvent)=>void):void;
};

const worker = globalThis as unknown as ServiceWorkerScope;

async function cacheShell(): Promise<void> {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(APP_SHELL);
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
  if (url.origin !== worker.location.origin) return;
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

worker.addEventListener('push',event=>{let value:unknown;try{value=event.data?.json();}catch{value=undefined;}const notification=safeNotification(value);event.waitUntil(worker.registration.showNotification(notification.title,{body:notification.body,icon:'/icons/app-icon.svg',badge:'/icons/app-icon.svg',data:{target:notification.target},tag:'home-health-reminder'}));});
worker.addEventListener('notificationclick',event=>{event.notification.close();const raw=event.notification.data,target=raw&&typeof raw==='object'&&typeof (raw as {target?:unknown}).target==='string'?(raw as {target:string}).target:'/';event.waitUntil(worker.clients.matchAll({type:'window',includeUncontrolled:true}).then(async clients=>{const existing=clients[0];if(existing){await existing.focus();await existing.navigate(target);return;}await worker.clients.openWindow(target);}));});
