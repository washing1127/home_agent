import {expect,test,vi} from 'vitest';
import {developmentWorkerOptions, loadConfiguredWorkerFeatures, stopWorkerRuntime} from '../src/entrypoints/worker';

test('worker stop aborts an active handler immediately and remains bounded',async()=>{const shutdown=new AbortController(),stopQueue=vi.fn(async()=>{}),closeDatabase=vi.fn(async()=>{});let aborted=false;const active=new Promise<void>(resolve=>shutdown.signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true}));const started=Date.now();await stopWorkerRuntime({stopConsumers:[async()=>{await new Promise(resolve=>setTimeout(resolve,10));}],shutdown,active:new Set([active]),stopQueue,closeDatabase},50);expect(aborted).toBe(true);expect(Date.now()-started).toBeLessThan(200);expect(stopQueue).toHaveBeenCalledOnce();expect(closeDatabase).toHaveBeenCalledOnce();});


test('production media features ignore legacy push factories and load TTS only',async()=>{const createPushProvider=vi.fn(()=>({send:vi.fn(),lookupResult:vi.fn()})),tts={synthesize:vi.fn()};const importer=vi.fn(async()=>({createPushProvider,createTtsSynthesizer:()=>tts}));const features=await loadConfiguredWorkerFeatures({HOME_HEALTH_PROVIDER_MODULE:'file:///run/home-health/providers.mjs'},{} as never,importer);expect(importer).toHaveBeenCalledWith('file:///run/home-health/providers.mjs');expect(features).toEqual({tts:{provider:tts}});expect(createPushProvider).not.toHaveBeenCalled();});

test('production provider module is rejected before consumers start when TTS is incompatible',async()=>{const importer=vi.fn(async()=>({createPushProvider:()=>({}),createTtsSynthesizer:()=>({})}));await expect(loadConfiguredWorkerFeatures({HOME_HEALTH_PROVIDER_MODULE:'file:///run/home-health/broken.mjs'},{} as never,importer)).rejects.toThrow('incompatible provider');});

test('production provider module may configure TTS without exporting notifications',async()=>{const tts={synthesize:vi.fn()},importer=vi.fn(async()=>({createTtsSynthesizer:()=>tts}));await expect(loadConfiguredWorkerFeatures({HOME_HEALTH_PROVIDER_MODULE:'file:///run/home-health/tts-only.mjs'},{} as never,importer)).resolves.toEqual({tts:{provider:tts}});});

test('development worker enables fake agent, attachment and playable TTS consumers for local end-to-end acceptance',async()=>{
 const options=developmentWorkerOptions('/tmp/home-health-development-attachments');
 expect(options.agent).toBeDefined();
 expect(options.attachment).toBeDefined();
 expect(options.tts).toBeDefined();
 const processor=await options.attachment!.createProcessor({attachmentProcessing:{}} as never);
 expect(processor).toMatchObject({prepare:expect.any(Function),process:expect.any(Function)});
 const speech=await options.tts!.provider.synthesize({text:'虚构验收回复',voice:'default',format:'audio/mpeg'},{signal:new AbortController().signal,taskRecordId:'fictional-task'});
 expect(speech.mimeType).toBe('audio/wav');
 expect(Buffer.from(speech.audio.subarray(0,4)).toString('ascii')).toBe('RIFF');
});
