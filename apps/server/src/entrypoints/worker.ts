import { readFile } from 'node:fs/promises';
import { createDatabase, createPgBossTaskQueue, type Database } from '@home-health/infrastructure';
import { MaintenancePeriodPayloadSchema, TaskDispatcher, TaskService, createTaskRegistry, AgentRunCoordinator, ModelTurnEngine, type ProviderRouter, type AgentToolRegistry } from '@home-health/application';
import { registerAgentRunHandler } from '../modules/agent/agent-run-handler';
import { publishPendingTasks } from '../modules/maintenance/publish-pending';
import { reconcileTasks } from '../modules/maintenance/reconcile-tasks';

export async function stopWorkerRuntime(input:{stopConsumers:readonly (()=>Promise<void>)[];shutdown:AbortController;active:ReadonlySet<Promise<unknown>>;stopQueue:()=>Promise<void>;closeDatabase:()=>Promise<void>},activeWaitMs=3_000){
 const consumerStops=Promise.allSettled(input.stopConsumers.map(stop=>stop()));
 input.shutdown.abort();
 await consumerStops;
 await Promise.race([Promise.allSettled([...input.active]),new Promise(resolve=>setTimeout(resolve,activeWaitMs))]);
 await input.stopQueue();
 await input.closeDatabase();
}

export type WorkerOptions = { agent?: { createRouter(database: Database): Promise<ProviderRouter>; tools?: AgentToolRegistry; retryDelaysSeconds?: readonly number[] } };
export async function startWorker(databaseUrl:string, options: WorkerOptions = {}){
 const database=createDatabase(databaseUrl),queue=await createPgBossTaskQueue(databaseUrl).start(),registry=createTaskRegistry();
 let stopping=false;
 const policy={executionTimeoutSeconds:30,maxAttempts:5,retryDelaysSeconds:[5,30,120,600,1800],progressMinIntervalSeconds:1};
 const periodPayload=MaintenancePeriodPayloadSchema;
 registry.register({taskName:'maintenance.publish_pending/v1',queueName:'maintenance',payloadSchema:periodPayload,policy,handler:{execute:async()=>({status:'succeeded',value:{published:await publishPendingTasks(database.taskRecovery,queue)}})}});
 registry.register({taskName:'maintenance.reconcile_tasks/v1',queueName:'maintenance',payloadSchema:periodPayload,policy,handler:{execute:async()=>({status:'succeeded',value:await reconcileTasks(database.taskRecovery,(name,id)=>queue.jobState(name,id))})}});
 if(options.agent){const router=await options.agent.createRouter(database);const coordinator=new AgentRunCoordinator({store:database.agentRuns,model:new ModelTurnEngine(router,database.agentModelAudit),...(options.agent.tools?{tools:options.agent.tools}:{}),timeoutMs:50_000});registerAgentRunHandler(registry,{store:database.agentRuns,coordinator});}
 const service=new TaskService(database.taskRuntime,new TaskDispatcher(registry));
 const shutdown=new AbortController(),active=new Set<Promise<unknown>>();
 const stopWork=await queue.work('maintenance',async delivery=>{if(stopping)return;const execution=service.execute(delivery.envelope,`worker-${process.pid}`,30,1,[5,30,120,600,1800],5,shutdown.signal,policy.progressMinIntervalSeconds);active.add(execution);try{await execution;}finally{active.delete(execution);}});
 const stopAgent = options.agent ? await queue.work('agent',async delivery=>{if(stopping)return;const definition=registry.get('agent.run/v1')!;const execution=service.execute(delivery.envelope,`worker-${process.pid}`,definition.policy.executionTimeoutSeconds,1,options.agent?.retryDelaysSeconds??definition.policy.retryDelaysSeconds,definition.policy.maxAttempts,shutdown.signal,definition.policy.progressMinIntervalSeconds);active.add(execution);try{await execution;}finally{active.delete(execution);}}) : undefined;
 const maintain=async()=>{if(stopping)return;await database.taskRecovery.ensurePeriodicMaintenance();await reconcileTasks(database.taskRecovery,(name,id)=>queue.jobState(name,id));await publishPendingTasks(database.taskRecovery,queue);};
 await maintain();const stopTick=await queue.workMaintenanceTick(maintain);
 return {agentEnabled:!!options.agent,async stop(){if(stopping)return;stopping=true;await stopWorkerRuntime({stopConsumers:[stopWork,stopTick,...(stopAgent?[stopAgent]:[])],shutdown,active,stopQueue:()=>queue.stop(),closeDatabase:()=>database.close()});}};
}
if(process.env.NODE_ENV!=='test'){const path=process.env.DATABASE_URL_FILE??'/run/secrets/database_url';void readFile(path,'utf8').then(value=>startWorker(value.trim())).then(worker=>{for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>void worker.stop());}).catch(()=>{process.exitCode=1;});}
