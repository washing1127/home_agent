import { Type, type Static, type TSchema } from '@sinclair/typebox';
import { API_SCHEMA_VERSION, InstantSchema, StrictObject, UUIDSchema } from './common';

const literals = <Values extends readonly string[]>(values: Values) => Type.Union(values.map(value => Type.Literal(value)));
export const EventIdSchema = Type.String({ pattern: '^[1-9][0-9]{0,18}$', maxLength: 19 });
export const EventCursorSchema = Type.String({ pattern: '^(0|[1-9][0-9]{0,18})$', maxLength: 19 });
export const SseQuerySchema = StrictObject({ lastEventId: Type.Optional(EventCursorSchema) });
export const SseCursorHeadersSchema = Type.Object({ 'last-event-id': Type.Optional(EventCursorSchema), accept: Type.String({ minLength: 1, maxLength: 512 }), origin: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })) }, { additionalProperties: true });
export const EntityVersionSchema = Type.String({ pattern: '^(0|[1-9][0-9]{0,18})$', maxLength: 19 });
const TextSchema = Type.String({ minLength: 1, maxLength: 16_000 });
const FileNameSchema = Type.String({ minLength: 1, maxLength: 512 });
const MediaTypeSchema = Type.String({ minLength: 3, maxLength: 255, pattern: '^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+$' });

export const AgentRunStatusSchema = literals(['queued', 'preparing_inputs', 'assembling_context', 'calling_model', 'executing_tools', 'validating_actions', 'executing_actions', 'composing_response', 'completed', 'completed_needs_confirmation', 'superseded', 'cancelled', 'failed_retryable', 'failed_terminal'] as const);
export const AttachmentProcessingStatusSchema = literals(['not_requested', 'queued', 'processing', 'transcribing', 'reading', 'completed', 'failed', 'superseded'] as const);
export const ConfirmationPublicStatusSchema = literals(['pending', 'confirmed', 'modified', 'rejected', 'expired', 'superseded'] as const);
export const MemoryPublicStatusSchema = literals(['active', 'pending', 'withdrawn', 'rejected', 'superseded'] as const);
export const ReminderPublicStatusSchema = literals(['pending_confirmation', 'active', 'paused', 'cancelled', 'completed'] as const);
export const TtsPublicStatusSchema = literals(['queued', 'processing', 'completed', 'failed', 'superseded'] as const);
export const SseEventTypeSchema = literals(['message_saved', 'agent_run_progress', 'attachment_progress', 'reply_started', 'reply_chunk', 'reply_completed', 'reply_superseded', 'confirmation_changed', 'memory_changed', 'reminder_changed', 'tts_changed', 'resync_required', 'session_revoked'] as const);

export const ConfirmationViewSchema = StrictObject({
  id: UUIDSchema, entityVersion: EntityVersionSchema, status: ConfirmationPublicStatusSchema,
  summary: Type.String({ minLength: 1, maxLength: 2_000 }),
  about: Type.String({ minLength: 1, maxLength: 200 }),
  editFields: Type.Array(StrictObject({
    key: Type.Literal('value'),
    label: Type.String({ minLength: 1, maxLength: 64 }),
    kind: Type.Literal('number'),
    value: Type.String({ maxLength: 128 }),
    minimum: Type.Number(),
    maximum: Type.Number(),
    step: Type.Number({ exclusiveMinimum: 0 }),
    suffix: Type.String({ minLength: 1, maxLength: 64 }),
  }), { maxItems: 1 }),
});
export const InteractionCardSchema = Type.Union([
  StrictObject({ kind: Type.Literal('confirmation'), confirmation: ConfirmationViewSchema }),
  StrictObject({ kind: Type.Literal('memory'), memory: StrictObject({ id: UUIDSchema, entityVersion: EntityVersionSchema, status: MemoryPublicStatusSchema, summary: Type.String({ minLength: 1, maxLength: 2_000 }), about: Type.String({ minLength: 1, maxLength: 200 }) }) }),
  StrictObject({ kind: Type.Literal('status'), messageKey: literals(['processing', 'waiting_confirmation', 'failed'] as const) }),
]);

const specs = {
  message_saved: { mutable: false, payload: StrictObject({ messageId: UUIDSchema }) },
  agent_run_progress: { mutable: true, payload: StrictObject({ runId: UUIDSchema, status: AgentRunStatusSchema }) },
  attachment_progress: { mutable: true, payload: StrictObject({ attachmentId: UUIDSchema, status: AttachmentProcessingStatusSchema }) },
  reply_started: { mutable: true, payload: StrictObject({ runId: UUIDSchema, streamId: UUIDSchema }) },
  reply_chunk: { mutable: true, payload: StrictObject({ runId: UUIDSchema, streamId: UUIDSchema, chunkIndex: Type.Integer({ minimum: 0, maximum: 1_000_000 }), text: TextSchema }) },
  reply_completed: { mutable: true, payload: StrictObject({ runId: UUIDSchema, streamId: UUIDSchema, messageId: UUIDSchema, textSha256: Type.String({ pattern: '^[a-f0-9]{64}$' }), text: TextSchema, cards: Type.Array(InteractionCardSchema, { maxItems: 32 }), assistantState: Type.Literal('complete') }) },
  reply_superseded: { mutable: true, payload: StrictObject({ runId: UUIDSchema, streamId: UUIDSchema, reason: literals(['newer_message', 'validation_failed', 'run_failed', 'run_cancelled'] as const) }) },
  confirmation_changed: { mutable: true, payload: StrictObject({ confirmationId: UUIDSchema, status: ConfirmationPublicStatusSchema }) },
  memory_changed: { mutable: true, payload: StrictObject({ memoryId: UUIDSchema, status: MemoryPublicStatusSchema }) },
  reminder_changed: { mutable: true, payload: StrictObject({ reminderId: UUIDSchema, status: ReminderPublicStatusSchema }) },
  tts_changed: { mutable: true, payload: StrictObject({ ttsId: UUIDSchema, status: TtsPublicStatusSchema }) },
  resync_required: { mutable: false, payload: StrictObject({ reason: literals(['cursor_invalid', 'cursor_expired', 'authorization_scope_changed'] as const), watermark: Type.String({ pattern: '^(0|[1-9][0-9]{0,18})$', maxLength: 19 }) }) },
  session_revoked: { mutable: false, payload: StrictObject({ reason: literals(['session_revoked', 'device_revoked', 'session_expired', 'member_inactive'] as const) }) },
} as const satisfies Record<Static<typeof SseEventTypeSchema>, { mutable: boolean; payload: TSchema }>;

function envelope<EventType extends keyof typeof specs>(eventType: EventType) {
  const spec = specs[eventType];
  return StrictObject({
    schemaVersion: Type.Literal(API_SCHEMA_VERSION), eventId: EventIdSchema, eventType: Type.Literal(eventType),
    occurredAt: InstantSchema, conversationId: Type.Optional(UUIDSchema),
    entityVersion: spec.mutable ? EntityVersionSchema : Type.Optional(EntityVersionSchema), payload: spec.payload,
  });
}

export const SseEnvelopeSchema = Type.Union((Object.keys(specs) as (keyof typeof specs)[]).map(envelope));
export type SseEventType = Static<typeof SseEventTypeSchema>;
type EventInput<EventType extends keyof typeof specs> = {
  eventType: EventType;
  conversationId?: string;
  payload: Static<(typeof specs)[EventType]['payload']>;
} & ((typeof specs)[EventType]['mutable'] extends true ? { entityVersion: string } : { entityVersion?: string });
export type SseEventInput = { [EventType in keyof typeof specs]: EventInput<EventType> }[keyof typeof specs];
export type SseEnvelope = SseEventInput & { schemaVersion: 1; eventId: string; occurredAt: string };

export const AttachmentViewSchema = StrictObject({
  id: UUIDSchema, entityVersion: EntityVersionSchema, fileName: FileNameSchema, mediaType: MediaTypeSchema,
  sizeBytes: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), uploadState: Type.Literal('stored'), processingState: AttachmentProcessingStatusSchema,
  extractedText: Type.Optional(Type.String({ minLength: 1, maxLength: 16000 })), extractionTruncated: Type.Optional(Type.Boolean()),
});
export const MessageContentViewSchema = Type.Union([
  StrictObject({ kind: Type.Literal('text'), text: TextSchema }), StrictObject({ kind: Type.Literal('attachments_only') }),
  StrictObject({ kind: Type.Literal('system_event'), messageKey: literals(['reply_superseded', 'processing_failed'] as const) }),
]);
export const MessageViewSchema = StrictObject({
  id: UUIDSchema, sequenceNo: Type.String({ pattern: '^[1-9][0-9]*$' }), role: literals(['user', 'assistant', 'system_event'] as const), createdAt: InstantSchema,
  content: MessageContentViewSchema, attachments: Type.Array(AttachmentViewSchema, { maxItems: 10 }), deliveryState: Type.Literal('saved'),
  assistantState: Type.Optional(literals(['streaming', 'complete', 'superseded', 'failed'] as const)), runId: Type.Optional(UUIDSchema),
  cards: Type.Optional(Type.Array(InteractionCardSchema, { maxItems: 32 })),
  favorite: Type.Optional(Type.Boolean()),
});
export const MessageFavoriteSchema = StrictObject({ messageId: UUIDSchema, favorite: Type.Boolean() });
export const MessageContextRequestSchema = StrictObject({
  messageId: UUIDSchema,
  direction: literals(['around', 'older', 'newer'] as const),
});
export const MessageContextSchema = StrictObject({
  items: Type.Array(MessageViewSchema, { maxItems: 21 }),
  hasOlder: Type.Boolean(),
  hasNewer: Type.Boolean(),
});
export type MessageFavorite = Static<typeof MessageFavoriteSchema>;
export type MessageContextRequest = Static<typeof MessageContextRequestSchema>;
export type MessageContext = Static<typeof MessageContextSchema>;
export const MessagePageSchema = StrictObject({
  items: Type.Array(MessageViewSchema, { maxItems: 100 }),
  nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 2_048 })),
  hasMore: Type.Boolean(),
});
export const QueryCursorPayloadSchema = StrictObject({
  v: Type.Literal(1), householdId: UUIDSchema, memberId: UUIDSchema, conversationId: UUIDSchema,
  beforeSequence: Type.String({ pattern: '^[1-9][0-9]*$', maxLength: 20 }),
});
export const EmptyQuerySchema = StrictObject({});
export const MessageHistoryQuerySchema = StrictObject({
  favorites: Type.Optional(Type.Literal('1')),
  limit: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,2}$', maxLength: 3 })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 2_048 })),
});
export const MessageSearchRequestSchema = Type.Object({
  favoritesOnly: Type.Optional(Type.Literal(true)),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 100, pattern: '^(?![\\s\\S]*\\u0000)[\\s\\S]*\\S' })),
  from: Type.Optional(InstantSchema),
  until: Type.Optional(InstantSchema),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  cursor: MessageHistoryQuerySchema.properties.cursor,
}, {
  additionalProperties: false,
  dependencies: { from: ['until'], until: ['from'] },
  anyOf: [
    { properties: { query: {} }, required: ['query'] },
    { properties: { from: {} }, required: ['from'] },
    { properties: { favoritesOnly: {} }, required: ['favoritesOnly'] },
  ],
});
export type MessageSearchRequest = Static<typeof MessageSearchRequestSchema>;
export const AgentRunParamsSchema = StrictObject({ runId: UUIDSchema });
export const CurrentConversationViewSchema = StrictObject({ id: UUIDSchema, latestSequenceNo: Type.String({ pattern: '^(0|[1-9][0-9]*)$' }), processingVersion: EntityVersionSchema, eventWatermark: Type.String({ pattern: '^(0|[1-9][0-9]{0,18})$', maxLength: 19 }) });
export const AgentRunViewSchema = StrictObject({
  id: UUIDSchema, triggerMessageId: UUIDSchema, status: AgentRunStatusSchema, processingVersion: EntityVersionSchema,
  userMessageKey: literals(['saved_waiting', 'preparing_attachment', 'transcribing_audio', 'reading_attachment', 'searching_records', 'analyzing', 'checking_records', 'composing_reply', 'waiting_confirmation', 'retryable_failure', 'terminal_failure', 'superseded'] as const),
  safeErrorCode: Type.Optional(literals(['TEMPORARILY_UNAVAILABLE', 'RUN_TIMEOUT', 'RUN_CANCELLED', 'RUN_SUPERSEDED'] as const)), entityVersion: EntityVersionSchema,
});
export const CurrentConversationStateSchema = StrictObject({ conversation: CurrentConversationViewSchema, activeRuns: Type.Array(AgentRunViewSchema, { maxItems: 32 }), attachments: Type.Array(AttachmentViewSchema, { maxItems: 128 }), confirmations: Type.Array(ConfirmationViewSchema, { maxItems: 128 }) });
