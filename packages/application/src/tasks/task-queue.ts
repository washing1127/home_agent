import { SafeError, type TaskTrace } from '@home-health/contracts';
import { enabledTaskDefinition, validateEnabledTaskEnvelope, type TaskQueueName } from './task-catalog';

export type TaskEnvelope = {protocol:'home-health-agent/task/v1';taskName:string;schemaVersion:1;taskRecordId:string;householdId:string;payload:unknown;createdAt:string;configSnapshotId:string;trace:TaskTrace};
export type PublishTaskInput={deliveryGeneration?:number;queueName:TaskQueueName;deduplicationKey:string;envelope:TaskEnvelope;startAfter?:Date};
export type QueueTaskRef={queueTaskId:string};
export interface TaskQueue { publish(input:PublishTaskInput):Promise<QueueTaskRef>; schedule(input:PublishTaskInput):Promise<QueueTaskRef>; cancel(queueTaskId:string):Promise<void>; }
export type QueueDelivery={queueTaskId:string;envelope:TaskEnvelope};
export type QueueHandler=(delivery:QueueDelivery)=>Promise<void>;
export interface TaskWorkerQueue extends TaskQueue { work(queueName:TaskQueueName,handler:QueueHandler):Promise<()=>Promise<void>>; }
function canonical(value:unknown):string{if(Array.isArray(value))return`[${value.map(canonical).join(',')}]`;if(value&&typeof value==='object')return`{${Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>`${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;return JSON.stringify(value);}
export function validateTaskPublication(input:PublishTaskInput){if(input.deliveryGeneration!==undefined&&(!Number.isSafeInteger(input.deliveryGeneration)||input.deliveryGeneration<0||input.deliveryGeneration>1_000))throw new SafeError({code:'INVALID_TASK_GENERATION',category:'validation',retryable:false,userMessage:'任务发布代次无效。'});validateEnabledTaskEnvelope(input.envelope);if(enabledTaskDefinition(input.envelope.taskName)?.queueName!==input.queueName)throw new SafeError({code:'INVALID_TASK_QUEUE',category:'protocol',retryable:false,userMessage:'后台任务队列无效。'});if(input.deduplicationKey.length>256)throw new SafeError({code:'INVALID_TASK_KEY',category:'validation',retryable:false,userMessage:'后台任务键无效。'});}

export class FakeTaskQueue implements TaskQueue {
 readonly jobs: Array<PublishTaskInput & QueueTaskRef>=[];
 async publish(input:PublishTaskInput){validateTaskPublication(input);const old=this.jobs.find(x=>x.queueName===input.queueName&&x.deduplicationKey===input.deduplicationKey);if(old){if(canonical(old.envelope)!==canonical(input.envelope))throw new SafeError({code:'IDEMPOTENCY_CONFLICT',category:'conflict',retryable:false,userMessage:'该后台任务键已用于其他请求。'});return {queueTaskId:old.queueTaskId};}const ref={queueTaskId:`018f4a90-7b25-7000-8000-${String(this.jobs.length+1).padStart(12,'0')}`};this.jobs.push({...input,...ref});return ref;}
 schedule(input:PublishTaskInput){return this.publish(input);}
 async cancel(queueTaskId:string){const job=this.jobs.find(x=>x.queueTaskId===queueTaskId);if(job)this.jobs.splice(this.jobs.indexOf(job),1);}
}
