import { inspect } from 'node:util';

import { Type } from '@sinclair/typebox';
import { describe, expect, test } from 'vitest';

import {
  ACTION_SCHEMA_VERSION,
  API_SCHEMA_VERSION,
  ApiSuccessSchema,
  ExecutionReceiptSchema,
  InstantSchema,
  JsonValueSchema,
  MAX_TEXT_LENGTH,
  MAX_SHORT_STRING_LENGTH,
  MODEL_TURN_PROTOCOL,
  MODEL_TURN_SCHEMA_VERSION,
  ModelTurnOutputSchema,
  PROVIDER_SCHEMA_VERSION,
  ProviderInstanceConfigSchema,
  ProviderResultSchema,
  SafeError,
  SafeErrorSchema,
  TASK_PROTOCOL,
  TASK_SCHEMA_VERSION,
  TOOL_SCHEMA_VERSION,
  TaskEnvelopeSchema,
  TaskResultSchema,
  ToolExecutionResultSchema,
  parseModelTurnOutput,
  SseEnvelopeSchema,
  MessageViewSchema,
  CurrentConversationStateSchema,
  AttachmentViewSchema,
  parseOrThrow,
  toSafeError,
} from '../src/index';

const UUID_A = '018f4f9e-7890-7abc-8def-0123456789ab';
const INSTANT = '2026-09-16T01:02:03.000Z';

describe('strict runtime validation', () => {
  test('SSE envelopes reject unknown fields and mismatched payloads', () => {
    expect(() => parseOrThrow(SseEnvelopeSchema, {
      schemaVersion: 1,
      eventId: '1',
      eventType: 'reply_chunk',
      occurredAt: INSTANT,
      entityVersion: '2',
      payload: { runId: UUID_A, streamId: UUID_A, chunkIndex: 0, text: '片段', leaked: true },
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(() => parseOrThrow(SseEnvelopeSchema, {
      schemaVersion: 1,
      eventId: '1',
      eventType: 'message_saved',
      occurredAt: INSTANT,
      payload: { runId: UUID_A },
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });
  test('SSE mutable variants require entity versions and reject non-public states', () => {
    const statusMutable = [
      ['agent_run_progress', { runId: UUID_A, status: 'calling_model' }],
      ['attachment_progress', { attachmentId: UUID_A, status: 'processing' }],
      ['confirmation_changed', { confirmationId: UUID_A, status: 'pending' }],
      ['memory_changed', { memoryId: UUID_A, status: 'active' }],
      ['reminder_changed', { reminderId: UUID_A, status: 'active' }],
      ['tts_changed', { ttsId: UUID_A, status: 'queued' }],
    ] as const;
    const versioned = [
      ...statusMutable,
      ['reply_started', { runId: UUID_A, streamId: UUID_A }],
      ['reply_chunk', { runId: UUID_A, streamId: UUID_A, chunkIndex: 0, text: '片段' }],
      ['reply_completed', { runId: UUID_A, streamId: UUID_A, messageId: UUID_A, textSha256: 'a'.repeat(64), text: '完整回复', cards: [], assistantState: 'complete' }],
      ['reply_superseded', { runId: UUID_A, streamId: UUID_A, reason: 'newer_message' }],
    ] as const;
    for (const [eventType, payload] of versioned) {
      expect(() => parseOrThrow(SseEnvelopeSchema, { schemaVersion: 1, eventId: '1', eventType, occurredAt: INSTANT, payload }))
        .toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    }
    for (const [eventType, payload] of statusMutable) {
      expect(() => parseOrThrow(SseEnvelopeSchema, { schemaVersion: 1, eventId: '1', eventType, occurredAt: INSTANT, entityVersion: '1', payload: { ...payload, status: 'internal_typo' } }))
        .toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    }
  });
  test('query views reject JSON placeholders and illegal run states', () => {
    expect(() => parseOrThrow(MessageViewSchema, {
      id: UUID_A, sequenceNo: '1', role: 'user', createdAt: INSTANT,
      content: { privatePrompt: 'not a public content view' }, attachments: [], deliveryState: 'saved',
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(() => parseOrThrow(CurrentConversationStateSchema, {
      conversation: { id: UUID_A, latestSequenceNo: '1', processingVersion: '1', eventWatermark: '1' },
      activeRuns: [{ id: UUID_A, triggerMessageId: UUID_A, status: 'invented', processingVersion: '1', userMessageKey: 'analyzing', entityVersion: '1' }],
      attachments: [], confirmations: [],
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });
  test('attachment views represent files above the configurable 25 MiB default', () => {
    const attachment = {
      id: UUID_A,
      entityVersion: '1',
      fileName: 'fictional-scan.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 32 * 1024 * 1024,
      uploadState: 'stored',
      processingState: 'not_requested',
    } as const;
    expect(parseOrThrow(AttachmentViewSchema, attachment)).toMatchObject({ sizeBytes: 32 * 1024 * 1024 });
    expect(() => parseOrThrow(AttachmentViewSchema, { ...attachment, sizeBytes: -1 })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(() => parseOrThrow(AttachmentViewSchema, { ...attachment, sizeBytes: Number.MAX_SAFE_INTEGER + 1 })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });
  test('rejects unknown properties without exposing the rejected value', () => {
    const rejectedValue = 'private-health-note';

    expect(() => parseOrThrow(ApiSuccessSchema(Type.String()), {
      ok: true,
      data: 'accepted',
      requestId: UUID_A,
      serverTime: INSTANT,
      rejectedValue,
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));

    try {
      parseOrThrow(ApiSuccessSchema(Type.String()), {
        ok: true,
        data: rejectedValue,
        requestId: UUID_A,
        serverTime: INSTANT,
        extra: rejectedValue,
      });
    } catch (error) {
      const serialized = JSON.stringify(error);
      expect(serialized).not.toContain(rejectedValue);
      expect(String(error)).not.toContain(rejectedValue);
      expect(inspect(error)).not.toContain(rejectedValue);
    }
  });

  test('rejects type mismatches instead of coercing values', () => {
    expect(() => parseOrThrow(TaskEnvelopeSchema(Type.Object({ attempt: Type.Integer() }, { additionalProperties: false })), {
      protocol: TASK_PROTOCOL,
      taskName: 'agent.run',
      schemaVersion: TASK_SCHEMA_VERSION,
      taskRecordId: UUID_A,
      householdId: UUID_A,
      payload: { attempt: '1' },
      createdAt: INSTANT,
      configSnapshotId: 'config-v1',
      trace: {},
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });

  test('rejects unmatched provider secret keys without bypassing value validation', () => {
    const rawSecret = 'raw-secret-value-private';
    const provider = {
      instanceName: 'primary-model',
      providerType: 'model',
      adapterName: 'fictional-model-adapter',
      enabled: true,
      serviceOrModel: 'fictional-primary',
      secretRefs: { '!unmatched': rawSecret },
      capabilities: {},
      limits: {},
    };

    try {
      parseOrThrow(ProviderInstanceConfigSchema, provider);
      expect.fail('Expected an unmatched dictionary key to be rejected.');
    } catch (error) {
      expect(error).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(JSON.stringify(error)).not.toContain(rawSecret);
    }
  });

  test('rejects newline dictionary keys and their unvalidated values', () => {
    const cases = [
      {
        schema: ProviderInstanceConfigSchema,
        value: {
          instanceName: 'primary-model',
          providerType: 'model',
          adapterName: 'fictional-model-adapter',
          enabled: true,
          serviceOrModel: 'fictional-primary',
          secretRefs: { 'credential\n': 'provider.primary.api_key' },
          capabilities: {},
          limits: {},
        },
      },
      {
        schema: SafeErrorSchema,
        value: {
          code: 'INTERNAL_ERROR',
          category: 'internal',
          retryable: false,
          userMessage: 'failed',
          details: { 'note\n': { private: 'unvalidated-object' } },
        },
      },
      {
        schema: JsonValueSchema,
        value: { 'note\n': 'x'.repeat(MAX_TEXT_LENGTH + 1) },
      },
    ];

    for (const { schema, value } of cases) {
      expect(() => parseOrThrow(schema, value)).toThrowError(
        expect.objectContaining({ code: 'VALIDATION_ERROR' }),
      );
    }
  });

  test('rejects overlong dictionary keys in provider, error, and JSON contracts', () => {
    const provider = {
      instanceName: 'primary-model',
      providerType: 'model',
      adapterName: 'fictional-model-adapter',
      enabled: true,
      serviceOrModel: 'fictional-primary',
      secretRefs: { ['a'.repeat(129)]: 'provider.primary.api_key' },
      capabilities: {},
      limits: {},
    };
    const safeError = {
      code: 'INTERNAL_ERROR',
      category: 'internal',
      retryable: false,
      userMessage: 'failed',
      details: { ['a'.repeat(129)]: 'bounded-value' },
    };
    const jsonValue = { ['a'.repeat(MAX_SHORT_STRING_LENGTH + 1)]: null };

    for (const [schema, value] of [
      [ProviderInstanceConfigSchema, provider],
      [SafeErrorSchema, safeError],
      [JsonValueSchema, jsonValue],
    ] as const) {
      expect(() => parseOrThrow(schema, value)).toThrowError(
        expect.objectContaining({ code: 'VALIDATION_ERROR' }),
      );
    }
  });

  test('rejects overlong strings at the model boundary', () => {
    expect(() => parseOrThrow(ModelTurnOutputSchema, {
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'final_response',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      message: {
        text: 'x'.repeat(16_001),
        evidenceRefs: [],
        receiptRefs: [],
      },
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });

  test('rejects JSON payloads beyond the supported nesting depth', () => {
    let details: unknown = 'value';
    for (let depth = 0; depth < 10; depth += 1) details = { nested: details };

    expect(() => parseOrThrow(ModelTurnOutputSchema, {
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [{
        proposalKey: 'proposal-deep',
        action: 'health_event.record',
        actionVersion: ACTION_SCHEMA_VERSION,
        sourceRefs: ['evidence-1'],
        payload: {
          relatedMemberRefs: ['member-operator'],
          eventKind: 'measurement',
          occurredAt: { originalExpression: 'today', precision: 'day' },
          eventState: 'occurred',
          statementKind: 'self_report',
          detailsSchemaVersion: 1,
          details,
        },
      }],
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });

  test('enforces top-level ModelTurn tool/action/reply exclusivity', () => {
    expect(() => parseOrThrow(ModelTurnOutputSchema, {
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'final_response',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      requests: [],
      message: { text: 'done', evidenceRefs: [], receiptRefs: [] },
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });

  test('rejects member, evidence, and receipt references absent from the trusted turn context', () => {
    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [{
        proposalKey: 'proposal-1',
        action: 'health_event.record',
        actionVersion: ACTION_SCHEMA_VERSION,
        sourceRefs: ['evidence-missing'],
        payload: {
          relatedMemberRefs: ['member-missing'],
          eventKind: 'measurement',
          occurredAt: { originalExpression: '今天', precision: 'day' },
          eventState: 'occurred',
          statementKind: 'self_report',
          detailsSchemaVersion: 1,
          details: { measurement: 'temperature', value: 38.5, unit: 'C' },
        },
      }],
    }, {
      memberRefs: new Set(['member-operator']),
      evidenceRefs: new Set(['evidence-current']),
      receiptRefs: new Set(),
      confirmationRefs: new Set(),
      confirmationActionTypes: new Map(),
      targetRefs: new Set(),
    })).toThrowError(expect.objectContaining({ code: 'MEMBER_REFERENCE_INVALID' }));
  });

  test('requires trusted references for every parsed model turn', () => {
    expect(() => {
      // @ts-expect-error Trusted runtime references are mandatory at this boundary.
      parseModelTurnOutput({
        protocol: MODEL_TURN_PROTOCOL,
        kind: 'final_response',
        schemaVersion: MODEL_TURN_SCHEMA_VERSION,
        message: { text: 'done', evidenceRefs: [], receiptRefs: [] },
      });
    }).toThrowError(expect.objectContaining({ code: 'REFERENCE_CONTEXT_REQUIRED' }));
  });

  test('requires final replies to cover the exact trusted receipt set', () => {
    const references = {
      memberRefs: new Set<string>(),
      evidenceRefs: new Set<string>(),
      receiptRefs: new Set(['receipt-1', 'receipt-2']),
      confirmationRefs: new Set<string>(),
      confirmationActionTypes: new Map(),
      targetRefs: new Set<string>(),
    };

    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'final_response',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      message: { text: 'only one result', evidenceRefs: [], receiptRefs: ['receipt-1'] },
    }, references)).toThrowError(expect.objectContaining({ code: 'RECEIPT_REFERENCE_COVERAGE_INVALID' }));

    expect(parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'final_response',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      message: { text: 'all results', evidenceRefs: [], receiptRefs: ['receipt-2', 'receipt-1'] },
    }, references)).toMatchObject({ kind: 'final_response' });
  });

  test('validates related-event, target, and modified-confirmation references', () => {
    const references = {
      memberRefs: new Set(['member-1']),
      evidenceRefs: new Set(['evidence-1']),
      receiptRefs: new Set<string>(),
      confirmationRefs: new Set(['confirmation-1']),
      confirmationActionTypes: new Map([['confirmation-1', 'health_event.correct' as const]]),
      targetRefs: new Set(['event-current']),
    };

    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [{
        proposalKey: 'proposal-related',
        action: 'health_event.record',
        actionVersion: ACTION_SCHEMA_VERSION,
        sourceRefs: ['evidence-1'],
        payload: {
          relatedMemberRefs: ['member-1'],
          eventKind: 'measurement',
          occurredAt: { originalExpression: 'today', precision: 'day' },
          eventState: 'occurred',
          statementKind: 'self_report',
          detailsSchemaVersion: 1,
          details: {},
          relatedEventRef: 'event-missing',
        },
      }],
    }, references)).toThrowError(expect.objectContaining({ code: 'TARGET_REFERENCE_INVALID' }));

    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [{
        proposalKey: 'proposal-modify',
        action: 'confirmation.resolve',
        actionVersion: ACTION_SCHEMA_VERSION,
        sourceRefs: ['evidence-1'],
        payload: {
          confirmationRef: 'confirmation-1',
          decision: 'modify',
          modifiedPayload: { target: { targetRef: 'event-missing' } },
        },
      }],
    }, references)).toThrowError(expect.objectContaining({ code: 'TARGET_REFERENCE_INVALID' }));
  });

  test('validates confirmation modifications against the original action payload schema', () => {
    const references = {
      memberRefs: new Set(['member-1']),
      evidenceRefs: new Set(['evidence-1']),
      receiptRefs: new Set<string>(),
      confirmationRefs: new Set(['confirmation-1']),
      confirmationActionTypes: new Map([['confirmation-1', 'reminder.propose' as const]]),
      targetRefs: new Set<string>(),
    };
    const proposal = {
      proposalKey: 'proposal-confirmation-modify',
      action: 'confirmation.resolve',
      actionVersion: ACTION_SCHEMA_VERSION,
      sourceRefs: ['evidence-1'],
      payload: {
        confirmationRef: 'confirmation-1',
        decision: 'modify',
        modifiedPayload: { content: 'private-invalid-modification' },
      },
    };

    try {
      parseModelTurnOutput({
        protocol: MODEL_TURN_PROTOCOL,
        kind: 'action_proposals',
        schemaVersion: MODEL_TURN_SCHEMA_VERSION,
        proposals: [proposal],
      }, references);
      expect.fail('Expected the mismatched modification payload to be rejected.');
    } catch (error) {
      expect(error).toMatchObject({ code: 'CONFIRMATION_MODIFICATION_INVALID' });
      expect(JSON.stringify(error)).not.toContain('private-invalid-modification');
    }

    const validProposal = {
      ...proposal,
      payload: {
        ...proposal.payload,
        modifiedPayload: {
          recipientMemberRef: 'member-1',
          content: 'Take medicine',
          schedule: {
            kind: 'once',
            at: { originalExpression: 'tomorrow at 9', precision: 'instant' },
          },
          timezone: 'Asia/Shanghai',
        },
      },
    };
    expect(parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [validProposal],
    }, references)).toMatchObject({ kind: 'action_proposals' });

    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [validProposal],
    }, { ...references, confirmationActionTypes: new Map() })).toThrowError(
      expect.objectContaining({ code: 'CONFIRMATION_METADATA_INVALID' }),
    );
  });

  test('applies composite member semantics to confirmation modifications', () => {
    const references = {
      memberRefs: new Set(['member-1', 'member-2', 'member-3']),
      evidenceRefs: new Set(['evidence-1']),
      receiptRefs: new Set<string>(),
      confirmationRefs: new Set(['confirmation-1']),
      confirmationActionTypes: new Map([['confirmation-1', 'health_event.composite_record' as const]]),
      targetRefs: new Set<string>(),
    };

    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [{
        proposalKey: 'proposal-composite-modify',
        action: 'confirmation.resolve',
        actionVersion: ACTION_SCHEMA_VERSION,
        sourceRefs: ['evidence-1'],
        payload: {
          confirmationRef: 'confirmation-1',
          decision: 'modify',
          modifiedPayload: {
            commonEvent: {
              relatedMemberRefs: ['member-1', 'member-2'],
              eventKind: 'exercise',
              occurredAt: { originalExpression: 'today', precision: 'day' },
              statementKind: 'family_report',
              detailsSchemaVersion: 1,
              details: {},
            },
            memberDetails: [{ memberRef: 'member-3', detailSchemaVersion: 1, details: {} }],
          },
        },
      }],
    }, references)).toThrowError(expect.objectContaining({ code: 'COMPOSITE_MEMBER_RELATION_INVALID' }));
  });

  test('requires composite member details to be a unique subset of common members', () => {
    const references = {
      memberRefs: new Set(['member-1', 'member-2', 'member-3']),
      evidenceRefs: new Set(['evidence-1']),
      receiptRefs: new Set<string>(),
      confirmationRefs: new Set<string>(),
      confirmationActionTypes: new Map(),
      targetRefs: new Set<string>(),
    };
    const proposal = {
      proposalKey: 'proposal-composite',
      action: 'health_event.composite_record',
      actionVersion: ACTION_SCHEMA_VERSION,
      sourceRefs: ['evidence-1'],
      payload: {
        commonEvent: {
          relatedMemberRefs: ['member-1', 'member-2'],
          eventKind: 'exercise',
          occurredAt: { originalExpression: 'today', precision: 'day' },
          statementKind: 'family_report',
          detailsSchemaVersion: 1,
          details: {},
        },
        memberDetails: [{ memberRef: 'member-1', detailSchemaVersion: 1, details: {} }],
      },
    };

    expect(parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [proposal],
    }, references)).toMatchObject({ kind: 'action_proposals' });

    const outsideMember = structuredClone(proposal);
    outsideMember.payload.memberDetails[0]!.memberRef = 'member-3';
    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [outsideMember],
    }, references)).toThrowError(expect.objectContaining({ code: 'COMPOSITE_MEMBER_RELATION_INVALID' }));

    const duplicateMember = structuredClone(proposal);
    duplicateMember.payload.memberDetails.push({ memberRef: 'member-1', detailSchemaVersion: 1, details: {} });
    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [duplicateMember],
    }, references)).toThrowError(expect.objectContaining({ code: 'COMPOSITE_MEMBER_RELATION_INVALID' }));
  });

  test('uses the strict reminder schedule contract for reminder modifications', () => {
    const references = {
      memberRefs: new Set<string>(),
      evidenceRefs: new Set(['evidence-1']),
      receiptRefs: new Set<string>(),
      confirmationRefs: new Set<string>(),
      confirmationActionTypes: new Map(),
      targetRefs: new Set(['reminder-1']),
    };
    const proposal = {
      proposalKey: 'proposal-reminder',
      action: 'reminder.modify',
      actionVersion: ACTION_SCHEMA_VERSION,
      sourceRefs: ['evidence-1'],
      payload: {
        target: { targetRef: 'reminder-1', expectedVersion: 2 },
        schedule: { kind: 'once', at: { originalExpression: 'tomorrow at 9', precision: 'instant' } },
      },
    };

    expect(parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [proposal],
    }, references)).toMatchObject({ kind: 'action_proposals' });

    expect(() => parseModelTurnOutput({
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [{ ...proposal, payload: { ...proposal.payload, schedule: { cron: '0 9 * * *' } } }],
    }, references)).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });

  test('rejects normalized nonexistent RFC 3339 calendar dates', () => {
    expect(() => parseOrThrow(InstantSchema, '2026-02-30T00:00:00Z')).toThrowError(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
    expect(parseOrThrow(InstantSchema, '2028-02-29T23:59:59.123Z')).toBe('2028-02-29T23:59:59.123Z');
  });

  test('rejects server-owned actor fields in action payloads', () => {
    expect(() => parseOrThrow(ModelTurnOutputSchema, {
      protocol: MODEL_TURN_PROTOCOL,
      kind: 'action_proposals',
      schemaVersion: MODEL_TURN_SCHEMA_VERSION,
      proposals: [{
        proposalKey: 'proposal-1',
        action: 'health_event.record',
        actionVersion: ACTION_SCHEMA_VERSION,
        sourceRefs: ['evidence-1'],
        payload: {
          operatorMemberId: UUID_A,
          relatedMemberRefs: ['member-operator'],
          eventKind: 'measurement',
          occurredAt: { originalExpression: 'today', precision: 'day' },
          eventState: 'occurred',
          statementKind: 'self_report',
          detailsSchemaVersion: 1,
          details: {},
        },
      }],
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });

  test('keeps task, provider, and tool envelopes strict and discriminated', () => {
    expect(() => parseOrThrow(TaskEnvelopeSchema(Type.Object({}, { additionalProperties: false })), {
      protocol: TASK_PROTOCOL,
      taskName: 'agent.run',
      schemaVersion: TASK_SCHEMA_VERSION,
      taskRecordId: UUID_A,
      householdId: UUID_A,
      payload: {},
      createdAt: INSTANT,
      configSnapshotId: 'config-v1',
      trace: {},
      unknown: true,
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));

    expect(() => parseOrThrow(TaskResultSchema(Type.String()), {
      schemaVersion: TASK_SCHEMA_VERSION,
      status: 'succeeded',
      value: 'done',
      error: {
        code: 'INTERNAL_ERROR',
        category: 'internal',
        retryable: false,
        userMessage: 'failed',
      },
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));

    expect(() => parseOrThrow(ProviderResultSchema(Type.String()), {
      ok: true,
      value: 'ok',
      error: {
        category: 'network',
        code: 'NETWORK',
        retryable: true,
        switchProviderAllowed: true,
        safeMessage: 'temporarily unavailable',
      },
      metadata: {
        schemaVersion: PROVIDER_SCHEMA_VERSION,
        providerType: 'model',
        providerInstance: 'primary-model',
        serviceOrModel: 'fictional-model',
        startedAt: INSTANT,
        finishedAt: INSTANT,
        latencyMs: 10,
      },
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));

    expect(() => parseOrThrow(ToolExecutionResultSchema, {
      schemaVersion: TOOL_SCHEMA_VERSION,
      requestKey: 'request-1',
      toolCallRef: 'tool-call-1',
      status: 'succeeded',
      data: {},
      evidenceRefs: [],
      retrievedAt: INSTANT,
      error: { code: 'INTERNAL_ERROR' },
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });
});

describe('SafeError', () => {
  test('round-trips safe primitive details through task, tool, and receipt contracts', () => {
    const safeError = {
      code: 'PROVIDER_FAILURE',
      category: 'provider' as const,
      retryable: true,
      userMessage: '服务暂时不可用。',
      details: {
        providerType: 'model',
        attempt: 2,
        degraded: true,
        retryAt: null,
      },
    };

    expect(parseOrThrow(TaskResultSchema(Type.String()), {
      schemaVersion: TASK_SCHEMA_VERSION,
      status: 'failed_retryable',
      error: safeError,
    })).toMatchObject({ error: { details: safeError.details } });

    expect(parseOrThrow(ToolExecutionResultSchema, {
      schemaVersion: TOOL_SCHEMA_VERSION,
      requestKey: 'request-1',
      toolCallRef: 'tool-call-1',
      status: 'failed',
      evidenceRefs: [],
      retrievedAt: INSTANT,
      error: safeError,
    })).toMatchObject({ error: { details: safeError.details } });

    expect(parseOrThrow(ExecutionReceiptSchema, {
      receiptRef: 'receipt-1',
      proposalKey: 'proposal-1',
      action: 'health_event.record',
      status: 'failed_retryable',
      error: safeError,
    })).toMatchObject({ error: { details: safeError.details } });
  });

  test('rejects overlong SafeError detail strings', () => {
    expect(() => parseOrThrow(TaskResultSchema(Type.String()), {
      schemaVersion: TASK_SCHEMA_VERSION,
      status: 'failed_terminal',
      error: {
        code: 'INTERNAL_ERROR',
        category: 'internal',
        retryable: false,
        userMessage: 'failed',
        details: { note: 'x'.repeat(MAX_SHORT_STRING_LENGTH + 1) },
      },
    })).toThrowError(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });

  test('serializes only safe fields and maps unknown errors to a stable fallback', () => {
    const secret = 'secret-provider-response';
    const cause = new Error(secret);
    const error = new SafeError({
      code: 'PROVIDER_FAILURE',
      category: 'provider',
      retryable: true,
      userMessage: '服务暂时不可用，请稍后重试。',
      adminMessage: 'Provider request failed.',
      details: { providerType: 'model' },
      cause,
    });

    for (const output of [JSON.stringify(error), String(error), inspect(error)]) {
      expect(output).not.toContain(secret);
      expect(output).not.toContain('stack');
    }
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'PROVIDER_FAILURE',
      category: 'provider',
      retryable: true,
      userMessage: '服务暂时不可用，请稍后重试。',
      adminMessage: 'Provider request failed.',
      details: { providerType: 'model' },
    });

    const unknown = toSafeError(cause);
    expect(unknown.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(unknown)).not.toContain(secret);
  });

  test('exports all phase-one envelope versions as stable integers', () => {
    expect({
      API_SCHEMA_VERSION,
      ACTION_SCHEMA_VERSION,
      MODEL_TURN_SCHEMA_VERSION,
      PROVIDER_SCHEMA_VERSION,
      TASK_SCHEMA_VERSION,
      TOOL_SCHEMA_VERSION,
    }).toEqual({
      API_SCHEMA_VERSION: 1,
      ACTION_SCHEMA_VERSION: 1,
      MODEL_TURN_SCHEMA_VERSION: 1,
      PROVIDER_SCHEMA_VERSION: 1,
      TASK_SCHEMA_VERSION: 1,
      TOOL_SCHEMA_VERSION: 1,
    });
  });
});

describe('phase 5 ingress contracts',()=>{test('accepts only agent.run/v1 as the concrete Agent Run task name',async()=>{const {AgentRunTaskEnvelopeSchema}=await import('../src/task');const {parseOrThrow}=await import('../src/common');const envelope={protocol:'home-health-agent/task/v1',taskName:'agent.run/v1',schemaVersion:1,taskRecordId:'018f0000-0000-7000-8000-000000000001',householdId:'018f0000-0000-7000-8000-000000000002',payload:{runId:'018f0000-0000-7000-8000-000000000003',messageId:'018f0000-0000-7000-8000-000000000004',processingVersion:'1'},createdAt:'2026-09-17T00:00:00.000Z',configSnapshotId:'runtime-v1',trace:{runId:'018f0000-0000-7000-8000-000000000003'}};expect(parseOrThrow(AgentRunTaskEnvelopeSchema,envelope)).toEqual(envelope);expect(()=>parseOrThrow(AgentRunTaskEnvelopeSchema,{...envelope,taskName:'attachment.process'})).toThrow();});});
