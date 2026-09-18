import type { TSchema } from '@sinclair/typebox';
import { SafeError } from '@home-health/contracts';
import { enabledTaskDefinition, validateEnabledTaskEnvelope, type TaskQueueName } from './task-catalog';
import type { TaskEnvelope } from './task-queue';

export type TaskOutcome={status:'succeeded';value:unknown}|{status:'cancelled'|'superseded';error?:SafeError}|{status:'failed_retryable'|'failed_terminal'|'waiting_reconciliation';error:SafeError};
export type TaskExecutionContext={lease?:import('../agent/types').TaskLease;householdId?:string;signal:AbortSignal;attempt:number;deadline:Date;heartbeat(progress:Readonly<Record<string,string|number|boolean|null>>):Promise<void>;assertCurrent():Promise<void>};
export type TaskDefinition={taskName:string;queueName:TaskQueueName;payloadSchema:TSchema;policy:{executionTimeoutSeconds:number;maxAttempts:number;retryDelaysSeconds:readonly number[];progressMinIntervalSeconds:number};handler:{execute(payload:unknown,context:TaskExecutionContext):Promise<TaskOutcome>}};
export function createTaskRegistry(){const values=new Map<string,TaskDefinition>();return {register(definition:TaskDefinition){const catalog=enabledTaskDefinition(definition.taskName);if(!catalog)throw new Error(`Unknown v1 task: ${definition.taskName}`);if(catalog.queueName!==definition.queueName)throw new Error(`Invalid queue for task: ${definition.taskName}`);if(values.has(definition.taskName))throw new Error(`Duplicate task: ${definition.taskName}`);values.set(definition.taskName,definition);},get(name:string){return values.get(name);},entries(){return [...values.values()] as readonly TaskDefinition[];}};}
export type TaskRegistry=ReturnType<typeof createTaskRegistry>;
export class TaskDispatcher { constructor(private readonly registry:TaskRegistry){} async dispatch(envelope:TaskEnvelope,context:TaskExecutionContext){validateEnabledTaskEnvelope(envelope);const definition=this.registry.get(envelope.taskName);if(!definition)throw new SafeError({code:'UNKNOWN_TASK',category:'protocol',retryable:false,userMessage:'无法处理该后台任务。'});return definition.handler.execute(envelope.payload,{...context,householdId:envelope.householdId});} }

export const V1_TASK_NAMES=['agent.run/v1','attachment.prepare/v1','attachment.transcribe/v1','attachment.extract/v1','summary.close_batch/v1','summary.build_topics/v1','summary.rebuild/v1','tts.generate/v1','reminder.materialize/v1','reminder.fire/v1','notification.push/v1','notification.reconcile_unknown/v1','maintenance.publish_pending/v1','maintenance.reconcile_tasks/v1','maintenance.cleanup_files/v1'] as const;
