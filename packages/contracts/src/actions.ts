import { Type, type Static, type TSchema } from '@sinclair/typebox';

import {
  ACTION_SCHEMA_VERSION,
  InstantSchema,
  JsonValueRef,
  MAX_ARRAY_ITEMS,
  MAX_SHORT_STRING_LENGTH,
  SafeIdentifierSchema,
  StrictDictionary,
  StrictObject,
} from './common';

export const SafeErrorSchema = StrictObject({
  code: SafeIdentifierSchema,
  category: Type.Union([
    Type.Literal('protocol'),
    Type.Literal('validation'),
    Type.Literal('permission'),
    Type.Literal('conflict'),
    Type.Literal('provider'),
    Type.Literal('timeout'),
    Type.Literal('cancelled'),
    Type.Literal('configuration'),
    Type.Literal('internal'),
  ]),
  retryable: Type.Boolean(),
  userMessage: Type.String({ minLength: 1, maxLength: 512 }),
  adminMessage: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
  details: Type.Optional(StrictDictionary(
    Type.String({
      minLength: 1,
      maxLength: 128,
      pattern: '^[^\\r\\n]+(?![\\s\\S])',
    }),
    Type.Union([
      Type.String({ maxLength: MAX_SHORT_STRING_LENGTH }),
      Type.Number(),
      Type.Boolean(),
      Type.Null(),
    ]),
    { maxProperties: 32 },
  )),
  retryAfterMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 86_400_000 })),
});

export const TemporalValueSchema = StrictObject({
  originalExpression: Type.String({ minLength: 1, maxLength: MAX_SHORT_STRING_LENGTH }),
  start: Type.Optional(InstantSchema),
  end: Type.Optional(InstantSchema),
  precision: Type.Union([
    Type.Literal('year'),
    Type.Literal('month'),
    Type.Literal('day'),
    Type.Literal('instant'),
    Type.Literal('range'),
    Type.Literal('unknown'),
  ]),
  timezone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
});

/** Local dates are supported only by health-event occurrence times. */
export const HealthEventTimeSchema = Type.Object({
  ...TemporalValueSchema.properties,
  localDate: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$', maxLength: 10, description: '事件所属的当地日历日期；仅用于 day 精度，并显式提供 timezone。服务端计算索引边界，不代表事件发生在零点。' })),
}, {
  additionalProperties: false,
  dependencies: { localDate: { properties: { precision: { const: 'day' }, timezone: { type: 'string' } }, required: ['timezone'] } },
});

export const QuantityValueSchema = StrictObject({
  value: Type.Optional(Type.Number()),
  min: Type.Optional(Type.Number()),
  max: Type.Optional(Type.Number()),
  unit: Type.String({ minLength: 1, maxLength: 64 }),
  originalExpression: Type.String({ minLength: 1, maxLength: MAX_SHORT_STRING_LENGTH }),
});

export const TargetReferenceSchema = StrictObject({
  targetRef: SafeIdentifierSchema,
  expectedVersion: Type.Optional(Type.Integer({ minimum: 1 })),
});

const MemberRefsSchema = Type.Array(SafeIdentifierSchema, {
  minItems: 1,
  maxItems: 32,
  uniqueItems: true,
});

export const RecordHealthEventPayloadSchema = StrictObject({
  relatedMemberRefs: MemberRefsSchema,
  eventKind: Type.Union([
    Type.Literal('sleep'),
    Type.Literal('measurement'),
    Type.Literal('diet'),
    Type.Literal('exercise'),
    Type.Literal('symptom'),
    Type.Literal('daily_health'),
    Type.Literal('medical'),
    Type.Literal('plan'),
  ]),
  occurredAt: HealthEventTimeSchema,
  eventState: Type.Union([
    Type.Literal('planned'),
    Type.Literal('ongoing'),
    Type.Literal('occurred'),
    Type.Literal('cancelled'),
  ]),
  statementKind: Type.Union([
    Type.Literal('self_report'),
    Type.Literal('family_report'),
    Type.Literal('document_extract'),
    Type.Literal('external_data'),
  ]),
  detailsSchemaVersion: Type.Literal(1),
  details: JsonValueRef,
  relatedEventRef: Type.Optional(SafeIdentifierSchema),
});

const CompositeHealthEventPayloadSchema = StrictObject({
  commonEvent: StrictObject({
    relatedMemberRefs: MemberRefsSchema,
    eventKind: Type.String({ minLength: 1, maxLength: 64 }),
    occurredAt: HealthEventTimeSchema,
    statementKind: Type.String({ minLength: 1, maxLength: 64 }),
    detailsSchemaVersion: Type.Literal(1),
    details: JsonValueRef,
  }),
  memberDetails: Type.Array(StrictObject({
    memberRef: SafeIdentifierSchema,
    occurredAt: Type.Optional(HealthEventTimeSchema),
    detailSchemaVersion: Type.Literal(1),
    details: JsonValueRef,
  }), { minItems: 1, maxItems: 32 }),
});

const CorrectHealthEventPayloadSchema = StrictObject({
  target: TargetReferenceSchema,
  correctionReason: Type.String({ minLength: 1, maxLength: 512 }),
  replace: StrictObject({
    relatedMemberRefs: Type.Optional(MemberRefsSchema),
    occurredAt: Type.Optional(HealthEventTimeSchema),
    eventState: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
    details: Type.Optional(JsonValueRef),
  }),
});

const ReasonTargetPayloadSchema = StrictObject({
  target: TargetReferenceSchema,
  reason: Type.String({ minLength: 1, maxLength: 512 }),
});

const ProposeMemoryPayloadSchema = StrictObject({
  relatedMemberRefs: MemberRefsSchema,
  memoryKind: Type.Union([Type.Literal('profile'), Type.Literal('health_fact'), Type.Literal('preference')]),
  contentSchemaVersion: Type.Literal(1),
  content: JsonValueRef,
  sensitivity: Type.Union([Type.Literal('ordinary'), Type.Literal('critical')]),
  validFrom: Type.Optional(TemporalValueSchema),
});

const CorrectMemoryPayloadSchema = StrictObject({
  target: TargetReferenceSchema,
  reason: Type.String({ minLength: 1, maxLength: 512 }),
  contentSchemaVersion: Type.Literal(1),
  content: JsonValueRef,
});

const FamilyKnowledgePayloadSchema = StrictObject({
  contentSchemaVersion: Type.Literal(1),
  content: JsonValueRef,
  applicableMemberRefs: Type.Optional(MemberRefsSchema),
  explicitSharingEvidenceRef: SafeIdentifierSchema,
});

const RecurrenceRuleSchema = Type.Union([
  StrictObject({ kind: Type.Literal('daily'), startAt: TemporalValueSchema, endAt: Type.Optional(TemporalValueSchema) }),
  StrictObject({
    kind: Type.Literal('weekly'),
    weekdays: Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { minItems: 1, maxItems: 7, uniqueItems: true }),
    startAt: TemporalValueSchema,
    endAt: Type.Optional(TemporalValueSchema),
  }),
  StrictObject({
    kind: Type.Literal('monthly'),
    dayOfMonth: Type.Integer({ minimum: 1, maximum: 31 }),
    startAt: TemporalValueSchema,
    endAt: Type.Optional(TemporalValueSchema),
  }),
  StrictObject({
    kind: Type.Literal('interval'),
    intervalMinutes: Type.Integer({ minimum: 1, maximum: 525_600 }),
    startAt: TemporalValueSchema,
    endAt: Type.Optional(TemporalValueSchema),
  }),
]);

export const ReminderScheduleSchema = Type.Union([
  StrictObject({ kind: Type.Literal('once'), at: TemporalValueSchema }),
  StrictObject({ kind: Type.Literal('recurring'), rule: RecurrenceRuleSchema }),
]);

const ProposeReminderPayloadSchema = StrictObject({
  recipientMemberRef: SafeIdentifierSchema,
  applicableMemberRefs: Type.Optional(MemberRefsSchema),
  content: Type.String({ minLength: 1, maxLength: 1_000 }),
  schedule: ReminderScheduleSchema,
  timezone: Type.String({ minLength: 1, maxLength: 64 }),
});

const ResolveConfirmationPayloadSchema = Type.Union([
  StrictObject({
    confirmationRef: SafeIdentifierSchema,
    decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
  }),
  StrictObject({
    confirmationRef: SafeIdentifierSchema,
    decision: Type.Literal('modify'),
    modifiedPayload: JsonValueRef,
  }),
]);

const ModifyReminderPayloadSchema = StrictObject({
  target: TargetReferenceSchema,
  content: Type.Optional(Type.String({ minLength: 1, maxLength: 1_000 })),
  schedule: Type.Optional(ReminderScheduleSchema),
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
});

const ReminderInstancePayloadSchema = StrictObject({
  target: TargetReferenceSchema,
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
});

const SnoozeReminderPayloadSchema = StrictObject({
  target: TargetReferenceSchema,
  at: TemporalValueSchema,
});

export const ACTION_PAYLOAD_SCHEMAS = Object.freeze({
  'health_event.record': RecordHealthEventPayloadSchema,
  'health_event.composite_record': CompositeHealthEventPayloadSchema,
  'health_event.correct': CorrectHealthEventPayloadSchema,
  'health_event.retract': ReasonTargetPayloadSchema,
  'confirmation.resolve': ResolveConfirmationPayloadSchema,
  'memory.propose': ProposeMemoryPayloadSchema,
  'memory.correct': CorrectMemoryPayloadSchema,
  'memory.retract': ReasonTargetPayloadSchema,
  'family_knowledge.propose': FamilyKnowledgePayloadSchema,
  'reminder.propose': ProposeReminderPayloadSchema,
  'reminder.modify': ModifyReminderPayloadSchema,
  'reminder.complete': ReminderInstancePayloadSchema,
  'reminder.snooze': SnoozeReminderPayloadSchema,
  'reminder.pause': ReminderInstancePayloadSchema,
  'reminder.resume': ReminderInstancePayloadSchema,
  'reminder.cancel': ReminderInstancePayloadSchema,
});

export type ActionType = keyof typeof ACTION_PAYLOAD_SCHEMAS;

export function getActionPayloadSchema(action: string): TSchema | undefined {
  if (!Object.hasOwn(ACTION_PAYLOAD_SCHEMAS, action)) return undefined;
  return ACTION_PAYLOAD_SCHEMAS[action as ActionType];
}

function proposalVariant<const TAction extends string, const TPayload extends TSchema>(
  action: TAction,
  payload: TPayload,
) {
  return StrictObject({
    proposalKey: SafeIdentifierSchema,
    action: Type.Literal(action),
    actionVersion: Type.Literal(ACTION_SCHEMA_VERSION),
    payload,
    sourceRefs: Type.Array(SafeIdentifierSchema, {
      minItems: 1,
      maxItems: MAX_ARRAY_ITEMS,
      uniqueItems: true,
    }),
  });
}

export const ActionProposalSchema = Type.Union([
  proposalVariant('health_event.record', ACTION_PAYLOAD_SCHEMAS['health_event.record']),
  proposalVariant('health_event.composite_record', ACTION_PAYLOAD_SCHEMAS['health_event.composite_record']),
  proposalVariant('health_event.correct', ACTION_PAYLOAD_SCHEMAS['health_event.correct']),
  proposalVariant('health_event.retract', ACTION_PAYLOAD_SCHEMAS['health_event.retract']),
  proposalVariant('confirmation.resolve', ACTION_PAYLOAD_SCHEMAS['confirmation.resolve']),
  proposalVariant('memory.propose', ACTION_PAYLOAD_SCHEMAS['memory.propose']),
  proposalVariant('memory.correct', ACTION_PAYLOAD_SCHEMAS['memory.correct']),
  proposalVariant('memory.retract', ACTION_PAYLOAD_SCHEMAS['memory.retract']),
  proposalVariant('family_knowledge.propose', ACTION_PAYLOAD_SCHEMAS['family_knowledge.propose']),
  proposalVariant('reminder.propose', ACTION_PAYLOAD_SCHEMAS['reminder.propose']),
  proposalVariant('reminder.modify', ACTION_PAYLOAD_SCHEMAS['reminder.modify']),
  proposalVariant('reminder.complete', ACTION_PAYLOAD_SCHEMAS['reminder.complete']),
  proposalVariant('reminder.snooze', ACTION_PAYLOAD_SCHEMAS['reminder.snooze']),
  proposalVariant('reminder.pause', ACTION_PAYLOAD_SCHEMAS['reminder.pause']),
  proposalVariant('reminder.resume', ACTION_PAYLOAD_SCHEMAS['reminder.resume']),
  proposalVariant('reminder.cancel', ACTION_PAYLOAD_SCHEMAS['reminder.cancel']),
]);

export const ExecutionReceiptSchema = StrictObject({
  receiptRef: SafeIdentifierSchema,
  proposalKey: SafeIdentifierSchema,
  action: SafeIdentifierSchema,
  status: Type.Union([
    Type.Literal('succeeded'),
    Type.Literal('needs_confirmation'),
    Type.Literal('rejected'),
    Type.Literal('failed_retryable'),
    Type.Literal('failed_terminal'),
    Type.Literal('unknown'),
    Type.Literal('not_executed_superseded'),
  ]),
  result: Type.Optional(StrictObject({
    objectRef: Type.Optional(SafeIdentifierSchema),
    currentVersion: Type.Optional(Type.Integer({ minimum: 1 })),
    eventKind: Type.Optional(RecordHealthEventPayloadSchema.properties.eventKind),
    summary: Type.String({ minLength: 1, maxLength: 1_000 }),
  })),
  confirmation: Type.Optional(StrictObject({
    confirmationRef: SafeIdentifierSchema,
    prompt: Type.String({ minLength: 1, maxLength: 1_000 }),
    allowedResponses: Type.Array(SafeIdentifierSchema, { minItems: 1, maxItems: 8, uniqueItems: true }),
  })),
  error: Type.Optional(SafeErrorSchema),
});

export type ActionProposal = Static<typeof ActionProposalSchema>;
export type ExecutionReceipt = Static<typeof ExecutionReceiptSchema>;
export { ACTION_SCHEMA_VERSION };
