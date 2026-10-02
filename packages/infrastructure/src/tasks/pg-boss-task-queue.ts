import { v5 } from 'uuid';
import { PgBoss } from 'pg-boss';
import { validateTaskPublication, type PublishTaskInput, type QueueHandler, type QueueTaskRef, type TaskQueueName, type TaskWorkerQueue } from '@home-health/application';

export class PgBossTaskQueue implements TaskWorkerQueue {
 private readonly jobQueues=new Map<string,string>();
 constructor(readonly boss:PgBoss){}
 async start(){await this.boss.start();return this;}
 async stop(){await this.boss.stop({graceful:true,timeout:5_000});}
 async publish(input:PublishTaskInput):Promise<QueueTaskRef>{validateTaskPublication(input);await this.boss.createQueue(input.queueName,{policy:'short'});const stableJobId=input.deliveryGeneration?v5(String(input.deliveryGeneration),input.envelope.taskRecordId):input.envelope.taskRecordId;const sent=await this.boss.send(input.queueName,input.envelope,{id:stableJobId,singletonKey:input.deduplicationKey,retryLimit:0,...(input.startAfter?{startAfter:input.startAfter}:{})});let id=sent;for(let attempt=0;!id&&attempt<50;attempt++){await new Promise(resolve=>setTimeout(resolve,20));id=(await this.boss.getJobById(input.queueName,stableJobId))?.id??null;}if(!id)throw new Error('Queue rejected task');this.jobQueues.set(id,input.queueName);return {queueTaskId:id};}
 schedule(input:PublishTaskInput){return this.publish(input);}
  async cancel(queueTaskId:string){const queue=this.jobQueues.get(queueTaskId);if(queue)await this.boss.cancel(queue,queueTaskId);}
 async exists(queueName:string,queueTaskId:string){return (await this.boss.getJobById(queueName,queueTaskId))!==null;}
 async jobState(queueName:string,queueTaskId:string){return (await this.boss.getJobById(queueName,queueTaskId))?.state??'missing';}
 async registerMaintenanceTick(){await this.boss.createQueue('maintenance-tick',{policy:'short'});await this.boss.schedule('maintenance-tick','* * * * *',{}, {key:'home-health-maintenance-v1',tz:'UTC',missed:'once'});}
 async workMaintenanceTick(handler:()=>Promise<void>){await this.registerMaintenanceTick();await this.boss.work('maintenance-tick',{batchSize:1},async()=>handler());return async()=>this.boss.offWork('maintenance-tick',{wait:false});}
 async work(queueName:TaskQueueName,handler:QueueHandler){await this.boss.createQueue(queueName,{policy:'short'});await this.boss.work(queueName,{batchSize:1},async jobs=>{for(const job of jobs)await handler({queueTaskId:job.id,envelope:job.data as never});});return async()=>this.boss.offWork(queueName,{wait:false});}
}
export function createPgBossTaskQueue(connectionString:string,schema='pgboss',onError:(error:Error)=>void=()=>undefined){
 const boss=new PgBoss({connectionString,schema});
 boss.on('error',onError);
 return new PgBossTaskQueue(boss);
}
