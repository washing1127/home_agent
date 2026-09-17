import { Type, type Static, type TSchema } from '@sinclair/typebox';

import {
  InstantSchema,
  SafeIdentifierSchema,
  StrictObject,
  TASK_SCHEMA_VERSION,
  UUIDSchema,
} from './common';
import { SafeErrorSchema } from './actions';

export const TASK_PROTOCOL = 'home-health-agent/task/v1' as const;

export const TaskNameSchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[a-z][a-z0-9_.-]*/v[1-9][0-9]*$',
});

export const TaskTraceSchema = StrictObject({
  requestId: Type.Optional(SafeIdentifierSchema),
  runId: Type.Optional(UUIDSchema),
  parentTaskRecordId: Type.Optional(UUIDSchema),
});

export function TaskEnvelopeSchema<T extends TSchema>(payload: T) {
  return StrictObject({
    protocol: Type.Literal(TASK_PROTOCOL),
    taskName: TaskNameSchema,
    schemaVersion: Type.Literal(TASK_SCHEMA_VERSION),
    taskRecordId: UUIDSchema,
    householdId: UUIDSchema,
    payload,
    createdAt: InstantSchema,
    configSnapshotId: SafeIdentifierSchema,
    trace: TaskTraceSchema,
  });
}
export const AgentRunTaskPayloadSchema = StrictObject({ runId: UUIDSchema, messageId: UUIDSchema, processingVersion: Type.String({ pattern: '^[1-9][0-9]*$' }) });
export const AgentRunTaskEnvelopeSchema = StrictObject({
  protocol: Type.Literal(TASK_PROTOCOL), taskName: Type.Literal('agent.run/v1'), schemaVersion: Type.Literal(TASK_SCHEMA_VERSION),
  taskRecordId: UUIDSchema, householdId: UUIDSchema, payload: AgentRunTaskPayloadSchema, createdAt: InstantSchema,
  configSnapshotId: SafeIdentifierSchema, trace: TaskTraceSchema,
});

export function TaskResultSchema<T extends TSchema>(value: T) {
  return Type.Union([
    StrictObject({
      schemaVersion: Type.Literal(TASK_SCHEMA_VERSION),
      status: Type.Literal('succeeded'),
      value,
    }),
    StrictObject({
      schemaVersion: Type.Literal(TASK_SCHEMA_VERSION),
      status: Type.Union([Type.Literal('failed_retryable'), Type.Literal('failed_terminal')]),
      error: SafeErrorSchema,
    }),
    StrictObject({
      schemaVersion: Type.Literal(TASK_SCHEMA_VERSION),
      status: Type.Union([Type.Literal('cancelled'), Type.Literal('superseded')]),
      error: Type.Optional(SafeErrorSchema),
    }),
  ]);
}

export type TaskTrace = Static<typeof TaskTraceSchema>;
export { TASK_SCHEMA_VERSION };
