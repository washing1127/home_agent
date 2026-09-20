import {expect,test,vi} from 'vitest';
import {loadConfiguredWorkerFeatures, stopWorkerRuntime} from '../src/entrypoints/worker';

test('worker stop aborts an active handler immediately and remains bounded',async()=>{const shutdown=new AbortController(),stopQueue=vi.fn(async()=>{}),closeDatabase=vi.fn(async()=>{});let aborted=false;const active=new Promise<void>(resolve=>shutdown.signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true}));const started=Date.now();await stopWorkerRuntime({stopConsumers:[async()=>{await new Promise(resolve=>setTimeout(resolve,10));}],shutdown,active:new Set([active]),stopQueue,closeDatabase},50);expect(aborted).toBe(true);expect(Date.now()-started).toBeLessThan(200);expect(stopQueue).toHaveBeenCalledOnce();expect(closeDatabase).toHaveBeenCalledOnce();});


test('production media features are loaded from one shared provider module',async()=>{const push={send:vi.fn(),lookupResult:vi.fn()},tts={synthesize:vi.fn()};const importer=vi.fn(async()=>({createPushProvider:()=>push,createTtsSynthesizer:()=>tts}));const features=await loadConfiguredWorkerFeatures({HOME_HEALTH_PROVIDER_MODULE:'file:///run/home-health/providers.mjs'},{} as never,importer);expect(importer).toHaveBeenCalledWith('file:///run/home-health/providers.mjs');expect(features).toEqual({push:{service:expect.anything()},tts:{provider:tts}});});

test('production provider module is rejected before consumers start when adapters are incompatible',async()=>{const importer=vi.fn(async()=>({createPushProvider:()=>({}),createTtsSynthesizer:()=>({})}));await expect(loadConfiguredWorkerFeatures({HOME_HEALTH_PROVIDER_MODULE:'file:///run/home-health/broken.mjs'},{} as never,importer)).rejects.toThrow('incompatible provider');});
