import { Type, type Static } from '@sinclair/typebox';
import { API_SCHEMA_VERSION, InstantSchema, SafeIdentifierSchema, StrictObject, UUIDSchema } from './common';

export const ReminderTodoSchema=StrictObject({id:UUIDSchema,reminderId:UUIDSchema,content:Type.String({minLength:1,maxLength:1000}),scheduledAt:InstantSchema,localScheduledAt:Type.Union([Type.String({minLength:16,maxLength:32}),Type.Null()]),status:Type.Union([Type.Literal('pending'),Type.Literal('triggered'),Type.Literal('snoozed')]),delivery:Type.Union([Type.Literal('notify'),Type.Literal('silent'),Type.Null()]),version:Type.String({pattern:'^[1-9][0-9]*$'})});
export const TodayTodosSchema=StrictObject({timezone:Type.String({minLength:1,maxLength:64}),items:Type.Array(ReminderTodoSchema,{maxItems:500})});
export const ReminderActionRequestSchema=StrictObject({schemaVersion:Type.Literal(API_SCHEMA_VERSION),actionKey:SafeIdentifierSchema});
export const SnoozeReminderRequestSchema=StrictObject({schemaVersion:Type.Literal(API_SCHEMA_VERSION),actionKey:SafeIdentifierSchema,scheduledAt:InstantSchema});
export const ReminderInstanceResultSchema=StrictObject({id:UUIDSchema,status:Type.Union([Type.Literal('pending'),Type.Literal('completed')]),version:Type.String({pattern:'^[1-9][0-9]*$'})});
export const CancelReminderResultSchema=StrictObject({id:UUIDSchema,status:Type.Literal('cancelled')});
export type ReminderActionRequest=Static<typeof ReminderActionRequestSchema>;
