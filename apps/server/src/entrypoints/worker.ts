import { readFile } from 'node:fs/promises';
import { Type } from '@sinclair/typebox';
import { createDatabase, createInitialCloudProviderRegistrations, createPgBossTaskQueue, FakeModelProvider, FakeProgram, LocalObjectStorage, CliAttachmentMediaTools, type Database } from '@home-health/infrastructure';
import { MaintenancePeriodPayloadSchema, TaskDispatcher, TaskService, createTaskRegistry, AgentRunCoordinator, AttachmentProcessor, ModelTurnEngine, RetrievalService, DefaultRetrievalStrategy, ContextBudgetStrategy, ProviderRegistry, ProviderRouter, RoutedAttachmentContentProviders, RoutedSummaryModel, SummaryApplicationService, AgentToolRegistry, type ProviderFileInput, type SummaryTaskService, registerAttachmentTaskHandlers, registerSummaryTaskHandlers } from '@home-health/application';
import { registerAgentRunHandler } from '../modules/agent/agent-run-handler';
import { publishPendingTasks } from '../modules/maintenance/publish-pending';
import { reconcileTasks } from '../modules/maintenance/reconcile-tasks';
import { registerTtsTaskHandler, type TtsSynthesizer } from '../modules/tasks/tts-handler';
import { createOperationalLogger } from '../bootstrap/logging';
import { operationalMetrics } from '../bootstrap/metrics';
import { assertWorkerAllowed } from '../bootstrap/isolated-runtime';
import { loadApplicationConfig, resolveModelInputTokenBudget } from '../bootstrap/config';
import { FileEnvironmentSecretResolver } from '../bootstrap/secrets';
import type { ApplicationConfig } from '../../../../config/schema/application.schema';
import { defaultHarnessProfile, type HarnessProfile } from '@home-health/application';
import { loadHarnessProfileFile } from './harness-cli';
import { createRoutedNutritionEstimator } from '../../../../packages/application/src/nutrition/provider-estimates';
import type { DailyDietContext } from '../../../../packages/application/src/health-insights/daily-diet-context';
import type { NutritionEstimate } from '../../../../packages/contracts/src/nutrition';
import type { TrustedRunContext } from '@home-health/application';
import { createHealthContextTool } from '../../../../packages/application/src/tools/health-context';
import { RoutedConversationSummarizer, type ConversationSummarizer } from '../../../../packages/application/src/agent/conversation-summary';
const logger=createOperationalLogger({service:'worker',version:process.env.npm_package_version??'0.0.0'});

export async function stopWorkerRuntime(input:{stopConsumers:readonly (()=>Promise<void>)[];shutdown:AbortController;active:ReadonlySet<Promise<unknown>>;stopQueue:()=>Promise<void>;closeDatabase:()=>Promise<void>},activeWaitMs=3_000){
 const consumerStops=Promise.allSettled(input.stopConsumers.map(stop=>stop()));
 input.shutdown.abort();
 await consumerStops;
 await Promise.race([Promise.allSettled([...input.active]),new Promise(resolve=>setTimeout(resolve,activeWaitMs))]);
 await input.stopQueue();
 await input.closeDatabase();
}

export type WorkerOptions = { agent?: { harnessProfile?: HarnessProfile; now?: () => Date; createRouter(database: Database): Promise<ProviderRouter>; tools?: AgentToolRegistry; conversationSummarizer?: ConversationSummarizer; nutrition?: (run:TrustedRunContext,context:DailyDietContext)=>Promise<NutritionEstimate[]>; retryDelaysSeconds?: readonly number[];timeoutMs?:number;inputTokenBudget?:number }; attachment?: { createProcessor(database:Database):Promise<AttachmentProcessor>|AttachmentProcessor }; summary?: { createService(database:Database):Promise<SummaryTaskService>|SummaryTaskService }; tts?: { provider:TtsSynthesizer } };
export const workerContextBudgetLimits=(inputTokenBudget=256_000)=>({maxCandidates:50,maxDetails:20,maxBytes:inputTokenBudget*4,maxTokens:inputTokenBudget});
type ProductionProviderModule={createTtsSynthesizer?(database:Database):TtsSynthesizer|Promise<TtsSynthesizer>};
export async function loadConfiguredWorkerFeatures(env:Readonly<Record<string,string|undefined>>,database:Database,importer:(specifier:string)=>Promise<unknown>=(specifier)=>import(specifier)):Promise<Pick<WorkerOptions,'tts'>>{
 const specifier=env.HOME_HEALTH_PROVIDER_MODULE;if(!specifier)return{};
 const loaded=await importer(specifier) as ProductionProviderModule,result:Pick<WorkerOptions,'tts'>={};
 if(loaded.createTtsSynthesizer){const provider=await loaded.createTtsSynthesizer(database) as Partial<TtsSynthesizer>;if(typeof provider?.synthesize!=='function')throw new Error('Configured provider module returned an incompatible provider');result.tts={provider:provider as TtsSynthesizer};}
 return result;
}

export function createWorkerHealthContextTool(database:Database,retrieval:RetrievalService){
 return createHealthContextTool({retrieval,listMembers:async householdId=>{
  const members:{id:string;label:string}[]=[];let after:string|undefined;
  do {const page=await database.repositories.members.listIncludingHistory(householdId,{limit:100,...(after?{after}:{})});
   members.push(...page.items.filter(member=>member.status==='active').map(member=>({id:member.id,label:member.preferredName})));after=page.nextCursor??undefined;
  }while(after);
  return members;
 }});
}

export async function createProductionWorkerOptions(config:ApplicationConfig,database:Database,paths:{secretsRoot:string;attachmentRoot:string;harnessProfilePath?:string;modelTraceDirectory?:string}):Promise<WorkerOptions>{
 const registeredTools=['health_context.search'];
 const harnessProfile=paths.harnessProfilePath?await loadHarnessProfileFile(paths.harnessProfilePath,registeredTools):defaultHarnessProfile(registeredTools);
 if(harnessProfile.limits.maxInputTokens>resolveModelInputTokenBudget(config))throw new Error('HARNESS_PROVIDER_BUDGET_EXCEEDED');
 const secretFiles:Record<string,{kind:'file';relativePath:string}>={};
 for(const instance of config.providers){for(const logicalName of Object.values(instance.secretRefs)){const relativePath=logicalName==='provider.deepseek.api_key'?'deepseek_api_key':logicalName==='provider.siliconflow.api_key'?'siliconflow_api_key':logicalName==='provider.boohee.api_key'?'boohee_api_key':undefined;if(!relativePath)throw new Error(`Unsupported production Provider Secret '${logicalName}'`);secretFiles[logicalName]={kind:'file',relativePath};}}
 const secrets=new FileEnvironmentSecretResolver({controlledRoot:paths.secretsRoot,sources:secretFiles});
 const registrations=createInitialCloudProviderRegistrations({foodCatalogCache:database.foodCatalogCache,...(paths.modelTraceDirectory ? { modelTraceDirectory: paths.modelTraceDirectory } : {})}).filter(item=>item.providerType!=='notification');
 const registry=await ProviderRegistry.build({registrations,instances:config.providers,routes:config.routes,secrets,snapshotId:'production'});
 const router=new ProviderRouter({registry,audit:database.providerCallAudit});
 const inputTokenBudget=Math.min(resolveModelInputTokenBudget(config),harnessProfile.limits.maxInputTokens);
 const retrieval=new RetrievalService(database.retrieval,new DefaultRetrievalStrategy(),new ContextBudgetStrategy(workerContextBudgetLimits(inputTokenBudget)));
 const tools=new AgentToolRegistry();
 tools.register(createWorkerHealthContextTool(database,retrieval));
 const ttsRoute=config.routes.text_to_speech,ttsProvider=ttsRoute?registry.get(ttsRoute.preferred)?.provider as Partial<TtsSynthesizer>|undefined:undefined;
 if(!ttsProvider||typeof ttsProvider.synthesize!=='function')throw new Error('Production text-to-speech Provider is unavailable');
 return{
  agent:{createRouter:async()=>router,inputTokenBudget,harnessProfile,tools,conversationSummarizer:new RoutedConversationSummarizer(router),...(config.routes.nutrition?{nutrition:createRoutedNutritionEstimator(router)}:{})},
  attachment:{createProcessor:()=>new AttachmentProcessor(database.attachmentProcessing,new LocalObjectStorage(paths.attachmentRoot),new CliAttachmentMediaTools(),new RoutedAttachmentContentProviders(router,registry.snapshotId),{purpose:'production-attachment',processorVersion:'1',providerInstance:'routed',serviceVersion:registry.snapshotId,requestSchemaVersion:1,parameters:{}})},
  summary:{createService:()=>new SummaryApplicationService(database.summaries,new RoutedSummaryModel(router,registry.snapshotId,'production-v1'))},
  tts:{provider:ttsProvider as TtsSynthesizer},
 };
}

export function developmentAgentOptions(): Pick<WorkerOptions,'agent'> {
 const response={protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'已收到这条虚构健康记录。',receiptRefs:[],evidenceRefs:[]}};
 return{agent:{createRouter:async database=>{const program=new FakeProgram(Array.from({length:256},()=>({kind:'success' as const,value:{output:JSON.stringify(response)}}))),provider=new FakeModelProvider(program),registry=await ProviderRegistry.build({registrations:[{providerType:'model',adapterName:'fake-development-model',adapterVersion:'1',capabilitiesSchema:Type.Object({},{additionalProperties:false}),limitsSchema:Type.Object({},{additionalProperties:false}),requiredSecretSlots:[],create:()=>provider}],instances:[{instanceName:'fake-development',providerType:'model',adapterName:'fake-development-model',enabled:true,serviceOrModel:'fake-v1',secretRefs:{},capabilities:{},limits:{}}],routes:{model:{preferred:'fake-development',fallbacks:[],retry:{maxAttemptsPerProvider:1,baseDelayMs:1,maxDelayMs:1},circuit:{failureThreshold:3,cooldownMs:1_000,probeLimit:1}}},secrets:{async getRequired(){throw new Error('Development fake has no secrets');}},snapshotId:'development-fake'});return new ProviderRouter({registry,audit:database.providerCallAudit});}}};
}

function developmentTone():Uint8Array{
 const sampleRate=16_000,durationSeconds=1,samples=sampleRate*durationSeconds,dataBytes=samples*2,buffer=Buffer.alloc(44+dataBytes);
 buffer.write('RIFF',0);buffer.writeUInt32LE(36+dataBytes,4);buffer.write('WAVE',8);buffer.write('fmt ',12);buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);buffer.writeUInt32LE(sampleRate,24);buffer.writeUInt32LE(sampleRate*2,28);buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);buffer.write('data',36);buffer.writeUInt32LE(dataBytes,40);
 for(let index=0;index<samples;index+=1){const envelope=Math.min(1,index/800,(samples-index)/800),value=Math.round(Math.sin(2*Math.PI*440*index/sampleRate)*0.18*32767*envelope);buffer.writeInt16LE(value,44+index*2);}
 return buffer;
}

export function developmentWorkerOptions(storageRoot='/app/data/attachments'): Pick<WorkerOptions,'agent'|'attachment'|'tts'> {
 const attachment={createProcessor:(database:Database)=>new AttachmentProcessor(
   database.attachmentProcessing,
   new LocalObjectStorage(storageRoot),
   new CliAttachmentMediaTools(),
   {
     async transcribe(_input,file:ProviderFileInput){return{inputSha256:file.sha256,text:'虚构语音转写：早餐吃了一碗粥，时间是早上八点。',warnings:[],confidence:0.95};},
     async analyzeImage(_input,file:ProviderFileInput){return{inputSha256:file.sha256,text:'虚构图片分析：一份用于验收的合成餐食图片。',warnings:[],confidence:0.95};},
     async analyzeDocument(input,file:ProviderFileInput){return{inputSha256:file.sha256,text:`虚构 PDF 第 ${input.partNo} 页提取结果。`,warnings:[],confidence:0.95,pageNo:input.partNo};},
   },
   {purpose:'development-acceptance',processorVersion:'1',providerInstance:'fake-development-attachment',serviceVersion:'fake-v1',requestSchemaVersion:1,parameters:{}},
 )};
 return{...developmentAgentOptions(),attachment,tts:{provider:{async synthesize(_input,context){if(context.signal.aborted)throw context.signal.reason;return{audio:developmentTone(),mimeType:'audio/wav'};}}}};
}
export async function startWorker(databaseUrl:string, options: WorkerOptions = {}, database=createDatabase(databaseUrl)){
 assertWorkerAllowed(process.env);
 const queue=await createPgBossTaskQueue(databaseUrl,'pgboss',()=>logger.error({status:'failed',errorCategory:'queue_connection'},'event')).start(),registry=createTaskRegistry();
 let stopping=false;
 const policy={executionTimeoutSeconds:30,maxAttempts:5,retryDelaysSeconds:[5,30,120,600,1800],progressMinIntervalSeconds:1};
 const periodPayload=MaintenancePeriodPayloadSchema;
 registry.register({taskName:'maintenance.publish_pending/v1',queueName:'maintenance',payloadSchema:periodPayload,policy,handler:{execute:async()=>({status:'succeeded',value:{published:await publishPendingTasks(database.taskRecovery,queue)}})}});
 registry.register({taskName:'maintenance.reconcile_tasks/v1',queueName:'maintenance',payloadSchema:periodPayload,policy,handler:{execute:async()=>({status:'succeeded',value:await reconcileTasks(database.taskRecovery,(name,id)=>queue.jobState(name,id))})}});
 if(options.attachment)registerAttachmentTaskHandlers(registry,await options.attachment.createProcessor(database));
 if(options.summary)registerSummaryTaskHandlers(registry,await options.summary.createService(database));
 if(options.tts)registerTtsTaskHandler(registry,database.tts,options.tts.provider);
 if(options.agent){const router=await options.agent.createRouter(database);const retrieval=new RetrievalService(database.retrieval,new DefaultRetrievalStrategy(),new ContextBudgetStrategy(workerContextBudgetLimits(options.agent.inputTokenBudget)));const coordinator=new AgentRunCoordinator({preserveModelReply:true,store:database.agentRuns,model:new ModelTurnEngine(router,database.agentModelAudit,{onHarnessAssembled:metadata=>{logger.info({status:'harness_assembled',configVersion:metadata.profileVersion,harnessSha256:metadata.sha256,estimatedInputTokens:metadata.estimatedInputTokens},'event');for(const section of metadata.report)logger.info({status:'harness_context',contextSection:section.name,originalCount:section.originalCount,retainedCount:section.retainedCount,trimReason:section.reason??'none'},'event');}}),retrieval,...(options.agent.now?{now:options.agent.now}:{}),...(options.agent.harnessProfile?{harnessProfile:options.agent.harnessProfile}:{}),...(options.agent.tools?{tools:options.agent.tools}:{}),...(options.agent.conversationSummarizer?{conversationSummarizer:options.agent.conversationSummarizer}:{}),...(options.agent.nutrition?{nutrition:options.agent.nutrition}:{}),timeoutMs:options.agent.timeoutMs??50_000});registerAgentRunHandler(registry,{store:database.agentRuns,coordinator});}
 const service=new TaskService(database.taskRuntime,new TaskDispatcher(registry));
 const shutdown=new AbortController(),active=new Set<Promise<unknown>>();
 const stopWork=await queue.work('maintenance',async delivery=>{if(stopping)return;const execution=service.execute(delivery.envelope,`worker-${process.pid}`,30,1,[5,30,120,600,1800],5,shutdown.signal,policy.progressMinIntervalSeconds);active.add(execution);try{await execution;}finally{active.delete(execution);}});
 const stopAgent = options.agent ? await queue.work('agent',async delivery=>{if(stopping)return;const definition=registry.get('agent.run/v1')!;const execution=service.execute(delivery.envelope,`worker-${process.pid}`,definition.policy.executionTimeoutSeconds,1,options.agent?.retryDelaysSeconds??definition.policy.retryDelaysSeconds,definition.policy.maxAttempts,shutdown.signal,definition.policy.progressMinIntervalSeconds);active.add(execution);try{await execution;}finally{active.delete(execution);}}) : undefined;
 const consume=async(queueName:'attachment'|'summary'|'media')=>queue.work(queueName,async delivery=>{if(stopping)return;const definition=registry.get(delivery.envelope.taskName);if(!definition||definition.queueName!==queueName)return;const execution=service.execute(delivery.envelope,`worker-${process.pid}`,definition.policy.executionTimeoutSeconds,1,definition.policy.retryDelaysSeconds,definition.policy.maxAttempts,shutdown.signal,definition.policy.progressMinIntervalSeconds);active.add(execution);try{await execution;}finally{active.delete(execution);}});
 const stopAttachment=options.attachment?await consume('attachment'):undefined;
 const stopSummary=options.summary?await consume('summary'):undefined;
 const stopMedia=options.tts?await consume('media'):undefined;
 let maintaining=false;
 const maintain=async()=>{if(stopping||maintaining)return;maintaining=true;try{await database.taskRecovery.ensurePeriodicMaintenance();await reconcileTasks(database.taskRecovery,(name,id)=>queue.jobState(name,id));await publishPendingTasks(database.taskRecovery,queue);}finally{maintaining=false;}};
 await maintain();
 const fastMaintenance=setInterval(()=>{void maintain().catch(()=>logger.error({status:'failed',errorCategory:'maintenance'},'event'));},1_000);
 const stopTick=await queue.workMaintenanceTick(maintain);
 operationalMetrics.setWorkerUp(true);logger.info({status:'started'},'event');
 return {agentEnabled:!!options.agent,attachmentEnabled:!!options.attachment,summaryEnabled:!!options.summary,remindersEnabled:false,pushEnabled:false,ttsEnabled:!!options.tts,async stop(){if(stopping)return;stopping=true;clearInterval(fastMaintenance);operationalMetrics.setWorkerUp(false);logger.info({status:'stopped'},'event');await stopWorkerRuntime({stopConsumers:[stopWork,stopTick,...(stopAgent?[stopAgent]:[]),...(stopAttachment?[stopAttachment]:[]),...(stopSummary?[stopSummary]:[]),...(stopMedia?[stopMedia]:[])],shutdown,active,stopQueue:()=>queue.stop(),closeDatabase:()=>database.close()});}};
}
if(process.env.NODE_ENV!=='test'){const path=process.env.DATABASE_URL_FILE??'/run/secrets/database_url';void Promise.resolve().then(()=>assertWorkerAllowed(process.env)).then(()=>Promise.all([readFile(path,'utf8'),loadApplicationConfig(process.env.HOME_HEALTH_CONFIG_FILE??'/app/config/application.json')])).then(async ([value,applicationConfig])=>{const databaseUrl=value.trim(),database=createDatabase(databaseUrl);try{const configured=await loadConfiguredWorkerFeatures(process.env,database),options:WorkerOptions=process.env.NODE_ENV==='development'?{...developmentWorkerOptions(process.env.HOME_HEALTH_ATTACHMENT_ROOT),...configured}:{...await createProductionWorkerOptions(applicationConfig,database,{...(process.env.HOME_HEALTH_MODEL_TRACE_DIR?{modelTraceDirectory:process.env.HOME_HEALTH_MODEL_TRACE_DIR}:{}),harnessProfilePath:process.env.HOME_HEALTH_HARNESS_FILE??'/app/config/harness-profile.json',secretsRoot:process.env.HOME_HEALTH_SECRETS_ROOT??'/run/secrets',attachmentRoot:process.env.HOME_HEALTH_ATTACHMENT_ROOT??'/app/data/attachments'}),...configured};return await startWorker(databaseUrl,options,database);}catch(error){await database.close();throw error;}}).then(worker=>{for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>void worker.stop());}).catch(()=>{process.exitCode=1;});}
