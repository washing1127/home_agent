import { AgentRunTaskPayloadSchema, SafeError, TaskEnvelopeSchema, TtsGenerateTaskPayloadSchema, parseOrThrow } from '@home-health/contracts';
import { Type, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { TaskEnvelope } from './task-queue';
import { CloseBatchTaskPayloadSchema,BuildTopicsTaskPayloadSchema,RebuildSummaryTaskPayloadSchema } from '../summaries/tasks';
import { AttachmentPartTaskPayloadSchema,AttachmentPrepareTaskPayloadSchema } from '../attachment-processing/contracts';

export const MaintenancePeriodPayloadSchema=Type.Object({periodKey:Type.String({pattern:'^\\d{4}-\\d{2}-\\d{2}T\\d{2}$'})},{additionalProperties:false});
export const ReminderMaterializeTaskPayloadSchema=Type.Object({requestedAt:Type.String({format:'date-time'})},{additionalProperties:false});
export const ReminderFireTaskPayloadSchema=Type.Object({reminderInstanceId:Type.String({format:'uuid'})},{additionalProperties:false});
export const PushTaskPayloadSchema=Type.Object({reminderInstanceId:Type.String({format:'uuid'}),generation:Type.Integer({minimum:1})},{additionalProperties:false});
export type TaskQueueName='agent'|'attachment'|'summary'|'reminder'|'media'|'maintenance';
type EnabledTask={queueName:TaskQueueName;payloadSchema:TSchema};
const enabled=new Map<string,EnabledTask>([
 ['agent.run/v1',{queueName:'agent',payloadSchema:AgentRunTaskPayloadSchema}],
 ['attachment.prepare/v1',{queueName:'attachment',payloadSchema:AttachmentPrepareTaskPayloadSchema}],
 ['attachment.transcribe/v1',{queueName:'attachment',payloadSchema:AttachmentPartTaskPayloadSchema}],
 ['attachment.extract/v1',{queueName:'attachment',payloadSchema:AttachmentPartTaskPayloadSchema}],
 ['summary.close_batch/v1',{queueName:'summary',payloadSchema:CloseBatchTaskPayloadSchema}],
 ['summary.build_topics/v1',{queueName:'summary',payloadSchema:BuildTopicsTaskPayloadSchema}],
 ['summary.rebuild/v1',{queueName:'summary',payloadSchema:RebuildSummaryTaskPayloadSchema}],
 ['reminder.materialize/v1',{queueName:'reminder',payloadSchema:ReminderMaterializeTaskPayloadSchema}],
 ['reminder.fire/v1',{queueName:'reminder',payloadSchema:ReminderFireTaskPayloadSchema}],
 ['notification.push/v1',{queueName:'reminder',payloadSchema:PushTaskPayloadSchema}],
 ['notification.reconcile_unknown/v1',{queueName:'reminder',payloadSchema:PushTaskPayloadSchema}],
 ['tts.generate/v1',{queueName:'media',payloadSchema:TtsGenerateTaskPayloadSchema}],
 ['maintenance.publish_pending/v1',{queueName:'maintenance',payloadSchema:MaintenancePeriodPayloadSchema}],
 ['maintenance.reconcile_tasks/v1',{queueName:'maintenance',payloadSchema:MaintenancePeriodPayloadSchema}],
]);
export function enabledTaskDefinition(taskName:string){return enabled.get(taskName);}
export function enabledTaskPayloadSchema(taskName:string){return enabled.get(taskName)?.payloadSchema;}
export function validateEnabledTaskEnvelope(envelope:TaskEnvelope){parseOrThrow(TaskEnvelopeSchema(Type.Unknown()),envelope);const definition=enabled.get(envelope.taskName);if(!definition)throw new SafeError({code:'UNKNOWN_TASK',category:'protocol',retryable:false,userMessage:'无法处理尚未启用的后台任务。'});if(!Value.Check(definition.payloadSchema,envelope.payload))throw new SafeError({code:'INVALID_TASK_PAYLOAD',category:'validation',retryable:false,userMessage:'后台任务格式无效。'});return envelope;}
export const ENABLED_TASK_NAMES=[...enabled.keys()] as readonly string[];
