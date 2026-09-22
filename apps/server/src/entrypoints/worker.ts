import { readFile } from 'node:fs/promises';
import { createDatabase, createPgBossTaskQueue, type Database } from '@home-health/infrastructure';
import { MaintenancePeriodPayloadSchema, PushDeliveryService, PushTaskPayloadSchema, TaskDispatcher, TaskService, createReminderScheduler, createTaskRegistry, AgentRunCoordinator, ModelTurnEngine, RetrievalService, DefaultRetrievalStrategy, ContextBudgetStrategy, type ProviderRouter, type AgentToolRegistry, type AttachmentProcessor, type SummaryTaskService, registerAttachmentTaskHandlers, registerSummaryTaskHandlers } from '@home-health/application';
import { registerAgentRunHandler } from '../modules/agent/agent-run-handler';
import { publishPendingTasks } from '../modules/maintenance/publish-pending';
import { reconcileTasks } from '../modules/maintenance/reconcile-tasks';
import { registerReminderTaskHandlers } from '../modules/tasks/reminder-handlers';
import { createPushTaskHandler } from '../modules/tasks/push-handlers';
import { registerTtsTaskHandler, type TtsSynthesizer } from '../modules/tasks/tts-handler';
import { createOperationalLogger } from '../bootstrap/logging';
import { operationalMetrics } from '../bootstrap/metrics';
import { assertWorkerAllowed } from '../bootstrap/isolated-runtime';
const logger=createOperationalLogger({service:'worker',version:process.env.npm_package_version??'0.0.0'});

export async function stopWorkerRuntime(input:{stopConsumers:readonly (()=>Promise<void>)[];shutdown:AbortController;active:ReadonlySet<Promise<unknown>>;stopQueue:()=>Promise<void>;closeDatabase:()=>Promise<void>},activeWaitMs=3_000){
 const consumerStops=Promise.allSettled(input.stopConsumers.map(stop=>stop()));
 input.shutdown.abort();
 await consumerStops;
 await Promise.race([Promise.allSettled([...input.active]),new Promise(resolve=>setTimeout(resolve,activeWaitMs))]);
 await input.stopQueue();
 await input.closeDatabase();
}

export type WorkerOptions = { agent?: { createRouter(database: Database): Promise<ProviderRouter>; tools?: AgentToolRegistry; retryDelaysSeconds?: readonly number[];timeoutMs?:number }; attachment?: { createProcessor(database:Database):Promise<AttachmentProcessor>|AttachmentProcessor }; summary?: { createService(database:Database):Promise<SummaryTaskService>|SummaryTaskService }; reminders?: boolean; push?: { service?:PushDeliveryService }; tts?: { provider:TtsSynthesizer } };
type ProductionProviderModule={createPushProvider(database:Database):unknown|Promise<unknown>;createTtsSynthesizer(database:Database):TtsSynthesizer|Promise<TtsSynthesizer>};
export async function loadConfiguredWorkerFeatures(env:Readonly<Record<string,string|undefined>>,database:Database,importer:(specifier:string)=>Promise<unknown>=(specifier)=>import(specifier)):Promise<Pick<WorkerOptions,'push'|'tts'>>{const specifier=env.HOME_HEALTH_PROVIDER_MODULE;if(!specifier)return{};const loaded=await importer(specifier) as Partial<ProductionProviderModule>;if(typeof loaded.createPushProvider!=='function'||typeof loaded.createTtsSynthesizer!=='function')throw new Error('Configured provider module must export createPushProvider and createTtsSynthesizer');const pushProvider=await loaded.createPushProvider(database) as Partial<ConstructorParameters<typeof PushDeliveryService>[1]>,provider=await loaded.createTtsSynthesizer(database) as Partial<TtsSynthesizer>;if(typeof pushProvider?.send!=='function'||typeof pushProvider.lookupResult!=='function'||typeof provider?.synthesize!=='function')throw new Error('Configured provider module returned an incompatible provider');return{push:{service:new PushDeliveryService(database.pushDelivery,pushProvider as ConstructorParameters<typeof PushDeliveryService>[1])},tts:{provider:provider as TtsSynthesizer}};}
export async function startWorker(databaseUrl:string, options: WorkerOptions = {}, database=createDatabase(databaseUrl)){
 assertWorkerAllowed(process.env);
 const queue=await createPgBossTaskQueue(databaseUrl).start(),registry=createTaskRegistry();
 const reminderScheduler=createReminderScheduler(database.reminderScheduling);
 let stopping=false;
 const policy={executionTimeoutSeconds:30,maxAttempts:5,retryDelaysSeconds:[5,30,120,600,1800],progressMinIntervalSeconds:1};
 const periodPayload=MaintenancePeriodPayloadSchema;
 registry.register({taskName:'maintenance.publish_pending/v1',queueName:'maintenance',payloadSchema:periodPayload,policy,handler:{execute:async()=>({status:'succeeded',value:{published:await publishPendingTasks(database.taskRecovery,queue)}})}});
 registry.register({taskName:'maintenance.reconcile_tasks/v1',queueName:'maintenance',payloadSchema:periodPayload,policy,handler:{execute:async()=>({status:'succeeded',value:await reconcileTasks(database.taskRecovery,(name,id)=>queue.jobState(name,id))})}});
 if(options.attachment)registerAttachmentTaskHandlers(registry,await options.attachment.createProcessor(database));
 if(options.summary)registerSummaryTaskHandlers(registry,await options.summary.createService(database));
 if(options.reminders!==false)registerReminderTaskHandlers(registry,reminderScheduler);
 if(options.push){const handler=createPushTaskHandler(options.push.service??new PushDeliveryService(database.pushDelivery,{send:async()=>{throw new Error('Notification provider is not configured');},lookupResult:async()=>{throw new Error('Notification provider is not configured');}}));for(const taskName of ['notification.push/v1','notification.reconcile_unknown/v1'] as const)registry.register({taskName,queueName:'reminder',payloadSchema:PushTaskPayloadSchema,policy:{executionTimeoutSeconds:30,maxAttempts:3,retryDelaysSeconds:[5,30,120],progressMinIntervalSeconds:1},handler});}
 if(options.tts)registerTtsTaskHandler(registry,database.tts,options.tts.provider);
 if(options.agent){const router=await options.agent.createRouter(database);const retrieval=new RetrievalService(database.retrieval,new DefaultRetrievalStrategy(),new ContextBudgetStrategy({maxCandidates:50,maxDetails:20,maxBytes:64*1024,maxTokens:16_000}));const coordinator=new AgentRunCoordinator({store:database.agentRuns,model:new ModelTurnEngine(router,database.agentModelAudit),retrieval,...(options.agent.tools?{tools:options.agent.tools}:{}),timeoutMs:options.agent.timeoutMs??50_000});registerAgentRunHandler(registry,{store:database.agentRuns,coordinator});}
 const service=new TaskService(database.taskRuntime,new TaskDispatcher(registry));
 const shutdown=new AbortController(),active=new Set<Promise<unknown>>();
 const stopWork=await queue.work('maintenance',async delivery=>{if(stopping)return;const execution=service.execute(delivery.envelope,`worker-${process.pid}`,30,1,[5,30,120,600,1800],5,shutdown.signal,policy.progressMinIntervalSeconds);active.add(execution);try{await execution;}finally{active.delete(execution);}});
 const stopAgent = options.agent ? await queue.work('agent',async delivery=>{if(stopping)return;const definition=registry.get('agent.run/v1')!;const execution=service.execute(delivery.envelope,`worker-${process.pid}`,definition.policy.executionTimeoutSeconds,1,options.agent?.retryDelaysSeconds??definition.policy.retryDelaysSeconds,definition.policy.maxAttempts,shutdown.signal,definition.policy.progressMinIntervalSeconds);active.add(execution);try{await execution;}finally{active.delete(execution);}}) : undefined;
 const consume=async(queueName:'attachment'|'summary'|'reminder'|'media')=>queue.work(queueName,async delivery=>{if(stopping)return;const definition=registry.get(delivery.envelope.taskName);if(!definition||definition.queueName!==queueName)return;const execution=service.execute(delivery.envelope,`worker-${process.pid}`,definition.policy.executionTimeoutSeconds,1,definition.policy.retryDelaysSeconds,definition.policy.maxAttempts,shutdown.signal,definition.policy.progressMinIntervalSeconds);active.add(execution);try{await execution;}finally{active.delete(execution);}});
 const stopAttachment=options.attachment?await consume('attachment'):undefined;
 const stopSummary=options.summary?await consume('summary'):undefined;
 const stopReminder=options.reminders!==false||options.push?await consume('reminder'):undefined;
 const stopMedia=options.tts?await consume('media'):undefined;
 let maintaining=false;
 const maintain=async()=>{if(stopping||maintaining)return;maintaining=true;try{await database.taskRecovery.ensurePeriodicMaintenance();if(options.reminders!==false)await reminderScheduler.materialize({now:new Date()});await reconcileTasks(database.taskRecovery,(name,id)=>queue.jobState(name,id));await publishPendingTasks(database.taskRecovery,queue);}finally{maintaining=false;}};
 await maintain();
 const fastMaintenance=setInterval(()=>{void maintain().catch(()=>logger.error({status:'failed',errorCategory:'maintenance'},'event'));},1_000);
 const stopTick=await queue.workMaintenanceTick(maintain);
 operationalMetrics.setWorkerUp(true);logger.info({status:'started'},'event');
 return {agentEnabled:!!options.agent,attachmentEnabled:!!options.attachment,summaryEnabled:!!options.summary,remindersEnabled:options.reminders!==false,pushEnabled:!!options.push,ttsEnabled:!!options.tts,async stop(){if(stopping)return;stopping=true;clearInterval(fastMaintenance);operationalMetrics.setWorkerUp(false);logger.info({status:'stopped'},'event');await stopWorkerRuntime({stopConsumers:[stopWork,stopTick,...(stopAgent?[stopAgent]:[]),...(stopAttachment?[stopAttachment]:[]),...(stopSummary?[stopSummary]:[]),...(stopReminder?[stopReminder]:[]),...(stopMedia?[stopMedia]:[])],shutdown,active,stopQueue:()=>queue.stop(),closeDatabase:()=>database.close()});}};
}
if(process.env.NODE_ENV!=='test'){const path=process.env.DATABASE_URL_FILE??'/run/secrets/database_url';void Promise.resolve().then(()=>assertWorkerAllowed(process.env)).then(()=>readFile(path,'utf8')).then(async value=>{const databaseUrl=value.trim(),database=createDatabase(databaseUrl);try{return await startWorker(databaseUrl,await loadConfiguredWorkerFeatures(process.env,database),database);}catch(error){await database.close();throw error;}}).then(worker=>{for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>void worker.stop());}).catch(()=>{process.exitCode=1;});}
