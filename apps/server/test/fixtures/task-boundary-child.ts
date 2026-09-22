import { createDatabase,createPgBossTaskQueue } from '@home-health/infrastructure';
import { MaintenancePeriodPayloadSchema,TaskDispatcher,TaskService,createTaskRegistry,type TaskEnvelope } from '@home-health/application';

const databaseUrl=process.env.TEST_DATABASE_URL,envelopeText=process.env.TASK_ENVELOPE,point=process.env.CRASH_POINT;
if(!databaseUrl||!envelopeText||(point!=='after_business'&&point!=='before_queue_ack'))throw new Error('Missing synthetic crash fixture input');
const envelope=JSON.parse(envelopeText) as TaskEnvelope,database=createDatabase(databaseUrl),registry=createTaskRegistry();
registry.register({taskName:'maintenance.publish_pending/v1',queueName:'maintenance',payloadSchema:MaintenancePeriodPayloadSchema,policy:{executionTimeoutSeconds:30,maxAttempts:2,retryDelaysSeconds:[1],progressMinIntervalSeconds:1},handler:{execute:async()=>{await database.adminOperations.putCliLedger(envelope.householdId,`fault:${envelope.taskRecordId}`,'synthetic-fingerprint',{exitCode:0,value:{schemaVersion:1,status:'committed'}});return{status:'succeeded',value:{committed:true}};}}});
const hold=async(event:string)=>{process.stdout.write(JSON.stringify({event})+'\n');await new Promise<void>(()=>undefined);};
const service=new TaskService(database.taskRuntime,new TaskDispatcher(registry),undefined,undefined,point==='after_business'?{afterDispatchBeforeFinish:()=>hold('business_committed')}:{afterFinishBeforeAck:()=>hold('task_finished_before_queue_ack')});
if(point==='before_queue_ack'){
  const queue=await createPgBossTaskQueue(databaseUrl,process.env.PGBOSS_SCHEMA??'pgboss').start();
  await queue.work('maintenance',async delivery=>{await service.execute(delivery.envelope,`fault-child-${process.pid}`,30,1);});
}else await service.execute(envelope,`fault-child-${process.pid}`,30,1);
setInterval(()=>{},60_000);
