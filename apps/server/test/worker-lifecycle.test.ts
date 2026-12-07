import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,test,vi} from 'vitest';
import {parseApplicationConfig} from '../src';
import {buildServer} from '../src';
import {createProductionWorkerOptions,developmentWorkerOptions, loadConfiguredWorkerFeatures, stopWorkerRuntime} from '../src/entrypoints/worker';
import {runContext} from '../../../packages/application/test/support/agent';
import {RoutedConversationSummarizer} from '../../../packages/application/src/agent/conversation-summary';

test('worker stop aborts an active handler immediately and remains bounded',async()=>{const shutdown=new AbortController(),stopQueue=vi.fn(async()=>{}),closeDatabase=vi.fn(async()=>{});let aborted=false;const active=new Promise<void>(resolve=>shutdown.signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true}));const started=Date.now();await stopWorkerRuntime({stopConsumers:[async()=>{await new Promise(resolve=>setTimeout(resolve,10));}],shutdown,active:new Set([active]),stopQueue,closeDatabase},50);expect(aborted).toBe(true);expect(Date.now()-started).toBeLessThan(200);expect(stopQueue).toHaveBeenCalledOnce();expect(closeDatabase).toHaveBeenCalledOnce();});


test('production media features ignore legacy push factories and load TTS only',async()=>{const createPushProvider=vi.fn(()=>({send:vi.fn(),lookupResult:vi.fn()})),tts={synthesize:vi.fn()};const importer=vi.fn(async()=>({createPushProvider,createTtsSynthesizer:()=>tts}));const features=await loadConfiguredWorkerFeatures({HOME_HEALTH_PROVIDER_MODULE:'file:///run/home-health/providers.mjs'},{} as never,importer);expect(importer).toHaveBeenCalledWith('file:///run/home-health/providers.mjs');expect(features).toEqual({tts:{provider:tts}});expect(createPushProvider).not.toHaveBeenCalled();});

test('production provider module is rejected before consumers start when TTS is incompatible',async()=>{const importer=vi.fn(async()=>({createPushProvider:()=>({}),createTtsSynthesizer:()=>({})}));await expect(loadConfiguredWorkerFeatures({HOME_HEALTH_PROVIDER_MODULE:'file:///run/home-health/broken.mjs'},{} as never,importer)).rejects.toThrow('incompatible provider');});

test('production provider module may configure TTS without exporting notifications',async()=>{const tts={synthesize:vi.fn()},importer=vi.fn(async()=>({createTtsSynthesizer:()=>tts}));await expect(loadConfiguredWorkerFeatures({HOME_HEALTH_PROVIDER_MODULE:'file:///run/home-health/tts-only.mjs'},{} as never,importer)).resolves.toEqual({tts:{provider:tts}});});

test('development worker enables fake agent, attachment and playable TTS consumers for local end-to-end acceptance',async()=>{
 const options=developmentWorkerOptions('/tmp/home-health-development-attachments');
 expect(options.agent).toBeDefined();
 expect(options.agent?.nutrition).toBeUndefined();
 expect(options.attachment).toBeDefined();
 expect(options.tts).toBeDefined();
 const processor=await options.attachment!.createProcessor({attachmentProcessing:{}} as never);
 expect(processor).toMatchObject({prepare:expect.any(Function),process:expect.any(Function)});
 const speech=await options.tts!.provider.synthesize({text:'虚构验收回复',voice:'default',format:'audio/mpeg'},{signal:new AbortController().signal,taskRecordId:'fictional-task'});
 expect(speech.mimeType).toBe('audio/wav');
 expect(Buffer.from(speech.audio.subarray(0,4)).toString('ascii')).toBe('RIFF');
});

test.each([false,true])('reviewed production config assembles agent, attachment, summary and TTS consumers; trace=%s',async tracing=>{
 const root=await mkdtemp(join(tmpdir(),'home-health-production-options-'));
 await Promise.all([writeFile(join(root,'deepseek_api_key'),'fictional-deepseek-key\n'),writeFile(join(root,'siliconflow_api_key'),'fictional-siliconflow-key\n')]);
 const config=parseApplicationConfig(await readFile('deploy/config/application.example.json','utf8'));
 const database={providerCallAudit:{},attachmentProcessing:{},summaries:{}} as never;
 const options=await createProductionWorkerOptions(config,database,{secretsRoot:root,attachmentRoot:'/tmp/fictional-production-attachments',...(tracing?{modelTraceDirectory:join(root,'traces')}:{})});
 expect(options.agent).toBeDefined();
 expect(options.attachment).toBeDefined();
 expect(options.summary).toBeDefined();
 expect(options.tts?.provider).toMatchObject({synthesize:expect.any(Function)});
 const router=await options.agent!.createRouter(database);
 expect(router.dependencies.registry.get(config.routes.model!.preferred)?.provider).toMatchObject({options:tracing?{modelTraceDirectory:join(root,'traces')}:expect.not.objectContaining({modelTraceDirectory:expect.anything()})});
 expect(options.agent?.nutrition).toBeUndefined();
});

test('production context enables the registered read-only health query and routed conversation summarizer', async () => {
 const root=await mkdtemp(join(tmpdir(),'home-health-context-options-'));
 await Promise.all([writeFile(join(root,'deepseek_api_key'),'fictional-deepseek-key\n'),writeFile(join(root,'siliconflow_api_key'),'fictional-siliconflow-key\n')]);
 const config=parseApplicationConfig(await readFile('deploy/config/application.example.json','utf8'));
 const run=runContext(), searched:unknown[]=[];
 const database={providerCallAudit:{},repositories:{members:{async listIncludingHistory(householdId:string){expect(householdId).toBe(run.householdId);return{items:[{id:run.actor.operatorMemberId,preferredName:'虚构成人',status:'active'},{id:'disabled-member',preferredName:'已停用',status:'inactive'}],nextCursor:null};}}},retrieval:{async search(intent:unknown){searched.push(intent);return{items:[],hasMore:false};},async expand(){throw new Error('no candidates');}}} as never;
 const options=await createProductionWorkerOptions(config,database,{secretsRoot:root,attachmentRoot:root});
 expect(options.agent?.conversationSummarizer).toBeInstanceOf(RoutedConversationSummarizer);
 expect(options.agent?.harnessProfile?.tools.decision).toContain('health_context.search');
 const tool=options.agent?.tools?.get('health_context.search',1);expect(tool).toBeDefined();
 const context={householdId:run.householdId,operatorMemberId:run.actor.operatorMemberId,signal:run.signal,deadlineAt:run.deadlineAt,resolveUrlRef:()=>''};
 const result=await tool!.execute({relatedMemberRefs:[run.actor.operatorMemberId],query:''},context);
 expect(result.data).toMatchObject({records:[],coverage:{includedCount:0}});
 expect(searched).toEqual([expect.objectContaining({householdId:run.householdId,targetMemberIds:[run.actor.operatorMemberId],partitions:['effective']})]);
 await expect(tool!.execute({relatedMemberRefs:['disabled-member'],query:''},context)).rejects.toThrow();
});

test('production custom Harness keeps an explicit empty tool allowlist disabled', async () => {
 const root=await mkdtemp(join(tmpdir(),'home-health-context-disabled-')),path=join(root,'harness.json');
 await Promise.all([writeFile(join(root,'deepseek_api_key'),'fictional-deepseek-key\n'),writeFile(join(root,'siliconflow_api_key'),'fictional-siliconflow-key\n')]);
 const config=parseApplicationConfig(await readFile('deploy/config/application.example.json','utf8'));
 const profile=JSON.parse(await readFile('config/examples/harness-profile.json','utf8')) as {tools:{decision:string[]}};
 profile.tools.decision=[];await writeFile(path,JSON.stringify(profile));
 const options=await createProductionWorkerOptions(config,{} as never,{secretsRoot:root,attachmentRoot:root,harnessProfilePath:path});
 expect(options.agent?.tools?.get('health_context.search',1)).toBeDefined();
 expect(options.agent?.harnessProfile?.tools.decision).toEqual([]);
 profile.tools.decision=['health_context.search'];await writeFile(path,JSON.stringify(profile));
 const enabled=await createProductionWorkerOptions(config,{} as never,{secretsRoot:root,attachmentRoot:root,harnessProfilePath:path});
 expect(enabled.agent?.harnessProfile?.tools.decision).toEqual(['health_context.search']);
});

test('production Worker routes optional nutrition through Boohee with its own file secret and audited calls',async()=>{
 const root=await mkdtemp(join(tmpdir(),'home-health-boohee-options-'));
 await Promise.all([writeFile(join(root,'deepseek_api_key'),'fictional-deepseek-key\n'),writeFile(join(root,'siliconflow_api_key'),'fictional-siliconflow-key\n'),writeFile(join(root,'boohee_api_key'),'fictional-boohee-key\n')]);
 const config=parseApplicationConfig(await readFile('deploy/config/application.example.json','utf8'));
 config.providers.push({instanceName:'boohee-main',providerType:'nutrition',adapterName:'boohee-food-database',enabled:true,serviceOrModel:'food-search-detail-v1',secretRefs:{apiKey:'provider.boohee.api_key'},capabilities:{supportsAbort:true,supportsProviderIdempotency:false,supportsResultLookup:false,reportsUsage:false,reportsCost:false,supportsMealAnalysis:true},limits:{maxCacheEntries:256,cacheTtlMs:86_400_000}});
 config.routes.nutrition={preferred:'boohee-main',fallbacks:[],retry:{maxAttemptsPerProvider:1,baseDelayMs:0,maxDelayMs:0},circuit:{failureThreshold:3,cooldownMs:1000,probeLimit:1}};
 const begin=vi.fn(async()=> '018f0f4d-7b35-7cc0-9d39-01b718eef001'),finish=vi.fn(async()=>true);
 const database={providerCallAudit:{begin,finish},attachmentProcessing:{},summaries:{}} as never;
 const fetcher=vi.fn(async(url:string|URL|Request,init?:RequestInit)=>{
  const parsed=new URL(String(url));expect(parsed.origin+parsed.pathname).toBe('https://api.boohee.com/open-apis/v1/food/search');
  expect(new Headers(init?.headers).get('x-api-key')).toBe('fictional-boohee-key');
  expect(init?.method).toBe('GET');expect(init?.body).toBeUndefined();expect(parsed.searchParams.get('keyword')).toBe('虚构米饭');expect(String(url)).not.toContain('不得发送');
  return new Response(JSON.stringify({code:0,message:'ok',data:{foods:[{code:'fictional-rice',name:'虚构米饭',calories:116,protein:2.6,fat:0.3,carbohydrate:25.7}]}}),{status:200});
 });
 vi.stubGlobal('fetch',fetcher);
 try{
  const options=await createProductionWorkerOptions(config,database,{secretsRoot:root,attachmentRoot:'/tmp/fictional-production-attachments'});
  expect(options.agent?.nutrition).toEqual(expect.any(Function));
  const run={...runContext(),deadlineAt:new Date(Date.now()+60_000)};
  const result=await options.agent!.nutrition!(run,{coverageNotes:[],groups:[{memberRef:'member-1',date:'2026-10-27',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'diet-1',isCurrent:true,intakeStatus:'reported',details:{food:'虚构米饭',amount:200,unit:'克',diagnosis:'不得发送'}}]}]});
  expect(result).toMatchObject([{eventRef:'diet-1',energyKcal:232,proteinGrams:5.2,carbohydrateGrams:51.4,fatGrams:0.6}]);
  expect(begin).toHaveBeenCalledOnce();expect(finish).toHaveBeenCalledOnce();expect(fetcher).toHaveBeenCalledOnce();
 }finally{vi.unstubAllGlobals();}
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
