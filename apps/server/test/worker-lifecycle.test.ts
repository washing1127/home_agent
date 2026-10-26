import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,test,vi} from 'vitest';
import {parseApplicationConfig} from '../src';
import {buildServer} from '../src';
import {createProductionWorkerOptions,developmentWorkerOptions, loadConfiguredWorkerFeatures, stopWorkerRuntime} from '../src/entrypoints/worker';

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

test('reviewed production config assembles agent, attachment, summary and TTS consumers from file secrets',async()=>{
 const root=await mkdtemp(join(tmpdir(),'home-health-production-options-'));
 await Promise.all([writeFile(join(root,'deepseek_api_key'),'fictional-deepseek-key\n'),writeFile(join(root,'siliconflow_api_key'),'fictional-siliconflow-key\n')]);
 const config=parseApplicationConfig(await readFile('deploy/config/application.example.json','utf8'));
 const database={providerCallAudit:{},attachmentProcessing:{},summaries:{}} as never;
 const options=await createProductionWorkerOptions(config,database,{secretsRoot:root,attachmentRoot:'/tmp/fictional-production-attachments'});
 expect(options.agent).toBeDefined();
 expect(options.attachment).toBeDefined();
 expect(options.summary).toBeDefined();
 expect(options.tts?.provider).toMatchObject({synthesize:expect.any(Function)});
 await expect(options.agent!.createRouter(database)).resolves.toBeDefined();
});

test('reverse proxy headers are trusted only from configured proxy addresses',async()=>{
 const app=buildServer(undefined,{trustedProxyAddresses:['127.0.0.1']});
 app.get('/test-ip',request=>({ip:request.ip}));
 const trusted=await app.inject({method:'GET',url:'/test-ip',remoteAddress:'127.0.0.1',headers:{'x-forwarded-for':'198.51.100.23'}});
 const untrusted=await app.inject({method:'GET',url:'/test-ip',remoteAddress:'192.0.2.8',headers:{'x-forwarded-for':'198.51.100.23'}});
 expect(trusted.json()).toEqual({ip:'198.51.100.23'});
 expect(untrusted.json()).toEqual({ip:'192.0.2.8'});
 await app.close();
});

test('production Worker loads the selected Harness file and rejects an uninstalled tool before opening secrets', async () => {
 const root=await mkdtemp(join(tmpdir(),'home-health-harness-options-')),path=join(root,'harness.json');
 const config=parseApplicationConfig(await readFile('deploy/config/application.example.json','utf8'));
 const profile=JSON.parse(await readFile('config/examples/harness-profile.json','utf8')) as {tools:{decision:string[]}};
 profile.tools.decision=['nutrition.search']; await writeFile(path,JSON.stringify(profile));
 await expect(createProductionWorkerOptions(config,{} as never,{secretsRoot:'/nonexistent/fictional-secrets',attachmentRoot:root,harnessProfilePath:path})).rejects.toThrow('HARNESS_TOOL_NOT_REGISTERED');
});
