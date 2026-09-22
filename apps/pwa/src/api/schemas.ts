import { Type, type Static } from '@sinclair/typebox';
import {
  API_SCHEMA_VERSION,
  AgentRunViewSchema,
  CurrentConversationStateSchema,
  CurrentConversationViewSchema,
  MessagePageSchema,
  SafeIdentifierSchema,
  SessionViewSchema,
  StrictObject,
  TodayTodosSchema,
  UUIDSchema,
} from '@home-health/contracts';

export const SubmitMessageResultSchema = StrictObject({
  message: StrictObject({ id: UUIDSchema, originalText: Type.Union([Type.String({ maxLength: 16_000 }), Type.Null()]), attachmentIds: Type.Array(UUIDSchema, { maxItems: 10 }) }),
  run: StrictObject({ id: UUIDSchema, status: Type.Literal('queued'), processingVersion: Type.String({ pattern: '^[1-9][0-9]*$' }) }),
  supersededRunIds: Type.Array(UUIDSchema, { maxItems: 32 }),
});
export const TtsRequestResultSchema = StrictObject({ status: Type.Union([Type.Literal('pending'), Type.Literal('completed'), Type.Literal('failed')]), cacheId: UUIDSchema, taskId: Type.Union([UUIDSchema, Type.Null()]) });
export const CompleteReminderResultSchema = StrictObject({ id: UUIDSchema, status: Type.Union([Type.Literal('pending'), Type.Literal('completed')]), version: Type.String({ pattern: '^[1-9][0-9]*$' }) });
export const SnoozeReminderResultSchema = CompleteReminderResultSchema;
export const CancelReminderResultSchema = StrictObject({ id: UUIDSchema, status: Type.Literal('cancelled') });
export const ResolveConfirmationResultSchema = StrictObject({ confirmationId: UUIDSchema, status: Type.Union([Type.Literal('confirmed'), Type.Literal('rejected')]), messageId: UUIDSchema, receipt: Type.Unknown() });
export const ClientActionRequestSchema = StrictObject({ schemaVersion: Type.Literal(API_SCHEMA_VERSION), actionKey: SafeIdentifierSchema });
export const UploadAttachmentResultSchema = StrictObject({ attachmentId: UUIDSchema, clientAttachmentKey: SafeIdentifierSchema, fileName: Type.String({ minLength: 1, maxLength: 512 }), mediaType: Type.String({ minLength: 3, maxLength: 255 }), sizeBytes: Type.Integer({ minimum: 0 }), uploadState: Type.Literal('stored'), processingState: Type.Literal('not_requested') });
export const PushConfigSchema = StrictObject({ publicKey: Type.String({ minLength: 1, maxLength: 1024 }) });
export const PushSubscriptionResultSchema = StrictObject({ id: UUIDSchema, status: Type.Literal('active') });

export type SessionResponse = Static<typeof SessionViewSchema>;
export type CurrentConversationResponse = Static<typeof CurrentConversationViewSchema>;
export type CurrentConversationStateResponse = Static<typeof CurrentConversationStateSchema>;
export type MessagePageResponse = Static<typeof MessagePageSchema>;
export type TodayTodosResponse = Static<typeof TodayTodosSchema>;
export type AgentRunResponse = Static<typeof AgentRunViewSchema>;
export type SubmitMessageResult = Static<typeof SubmitMessageResultSchema>;
