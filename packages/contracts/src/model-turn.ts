import { Type, type Static } from '@sinclair/typebox';
import {ModelNutritionEstimatesSchema as NutritionEstimatesSchema} from './nutrition';

import {
  MAX_ARRAY_ITEMS,
  MAX_TEXT_LENGTH,
  MODEL_TURN_SCHEMA_VERSION,
  JsonValueSchema,
  SafeIdentifierSchema,
  StrictObject,
  parseOrThrow,
} from './common';
import {
  ACTION_PAYLOAD_SCHEMAS,
  ActionProposalSchema,
  getActionPayloadSchema,
  type ActionType,
} from './actions';
import { SafeError } from './errors';
import { ToolRequestSchema } from './tools';

export const MODEL_TURN_PROTOCOL = 'home-health-agent/model-turn/v1' as const;

export const ToolRequestsOutputSchema = StrictObject({
  protocol: Type.Literal(MODEL_TURN_PROTOCOL),
  kind: Type.Literal('tool_requests'),
  schemaVersion: Type.Literal(MODEL_TURN_SCHEMA_VERSION),
  requests: Type.Array(ToolRequestSchema, { minItems: 1, maxItems: MAX_ARRAY_ITEMS }),
});

export const ActionProposalsOutputSchema = StrictObject({
  protocol: Type.Literal(MODEL_TURN_PROTOCOL),
  kind: Type.Literal('action_proposals'),
  schemaVersion: Type.Literal(MODEL_TURN_SCHEMA_VERSION),
  proposals: Type.Array(ActionProposalSchema, { minItems: 1, maxItems: MAX_ARRAY_ITEMS }),
});

export const FinalResponseOutputSchema = StrictObject({
  protocol: Type.Literal(MODEL_TURN_PROTOCOL),
  kind: Type.Literal('final_response'),
  schemaVersion: Type.Literal(MODEL_TURN_SCHEMA_VERSION),
  dietWriteStatus: Type.Optional(Type.Union([Type.Literal('not_requested'), Type.Literal('cancelled'), Type.Literal('needs_clarification'), Type.Literal('recorded'), Type.Literal('failed')])),
  nutritionEstimates: Type.Optional(NutritionEstimatesSchema),
  nutritionAdvice: Type.Optional(Type.String({maxLength:600})),
  message: StrictObject({
    text: Type.String({ minLength: 1, maxLength: MAX_TEXT_LENGTH }),
    evidenceRefs: Type.Array(SafeIdentifierSchema, { maxItems: MAX_ARRAY_ITEMS, uniqueItems: true }),
    receiptRefs: Type.Array(SafeIdentifierSchema, { maxItems: MAX_ARRAY_ITEMS, uniqueItems: true }),
    dataCoverage: Type.Optional(StrictObject({
      from: Type.Optional(Type.String({ format: 'date-time' })),
      to: Type.Optional(Type.String({ format: 'date-time' })),
      lastUpdatedAt: Type.Optional(Type.String({ format: 'date-time' })),
    })),
    uncertaintyNotes: Type.Optional(Type.Array(
      Type.String({ minLength: 1, maxLength: 1_000 }),
      { maxItems: 32 },
    )),
  }),
});

export const ModelTurnOutputSchema = Type.Union([
  ToolRequestsOutputSchema,
  ActionProposalsOutputSchema,
  FinalResponseOutputSchema,
], { $defs: { JsonValue: JsonValueSchema } });

export type ModelTurnOutput = Static<typeof ModelTurnOutputSchema>;

export type ModelTurnReferences = {
  memberRefs: ReadonlySet<string>;
  evidenceRefs: ReadonlySet<string>;
  receiptRefs: ReadonlySet<string>;
  previousReceiptRefs?: ReadonlySet<string>;
  confirmationRefs: ReadonlySet<string>;
  confirmationActionTypes: ReadonlyMap<string, ActionType>;
  targetRefs: ReadonlySet<string>;
};

type CompositeHealthEventPayload = Static<
  (typeof ACTION_PAYLOAD_SCHEMAS)['health_event.composite_record']
>;

const ignoredReferenceContainers = new Set(['content', 'details']);

function collectReferences(value: unknown, names: ReadonlySet<string>, output: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectReferences(item, names, output);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (ignoredReferenceContainers.has(key)) continue;
    if (names.has(key) && typeof child === 'string') output.push(child);
    if (names.has(key) && Array.isArray(child)) {
      for (const item of child) if (typeof item === 'string') output.push(item);
    }
    collectReferences(child, names, output);
  }
}

function assertReferences(
  values: readonly string[],
  allowed: ReadonlySet<string>,
  code: string,
  adminMessage: string,
): void {
  if (values.some((value) => !allowed.has(value))) {
    throw new SafeError({
      code,
      category: 'protocol',
      retryable: false,
      userMessage: '模型返回了无效的引用。',
      adminMessage,
    });
  }
}

function assertUniqueKeys(values: readonly string[], code: string): void {
  if (new Set(values).size !== values.length) {
    throw new SafeError({
      code,
      category: 'protocol',
      retryable: false,
      userMessage: '模型返回了重复的请求标识。',
      adminMessage: 'ModelTurn output contains duplicate local keys.',
    });
  }
}

function assertCompositeMemberPayload(payload: CompositeHealthEventPayload): void {
  const commonMembers = new Set(payload.commonEvent.relatedMemberRefs);
  const detailMembers = payload.memberDetails.map(({ memberRef }) => memberRef);
  if (new Set(detailMembers).size !== detailMembers.length
    || detailMembers.some((memberRef) => !commonMembers.has(memberRef))) {
    throw new SafeError({
      code: 'COMPOSITE_MEMBER_RELATION_INVALID',
      category: 'protocol',
      retryable: false,
      userMessage: '模型返回了无效的共同事件成员明细。',
      adminMessage: 'Composite member details must be a unique subset of common event members.',
    });
  }
}

function assertCompositeMemberRelations(output: Extract<ModelTurnOutput, { kind: 'action_proposals' }>): void {
  for (const proposal of output.proposals) {
    if (proposal.action === 'health_event.composite_record') {
      assertCompositeMemberPayload(proposal.payload);
    }
  }
}

function confirmationMetadataError(): SafeError {
  return new SafeError({
    code: 'CONFIRMATION_METADATA_INVALID',
    category: 'protocol',
    retryable: false,
    userMessage: '待确认操作的类型信息无效。',
    adminMessage: 'Confirmation metadata does not identify a supported original action.',
  });
}

function assertConfirmationModifications(
  output: Extract<ModelTurnOutput, { kind: 'action_proposals' }>,
  references: ModelTurnReferences,
): void {
  for (const proposal of output.proposals) {
    if (proposal.action !== 'confirmation.resolve' || proposal.payload.decision !== 'modify') continue;
    let originalAction: ActionType | undefined;
    try {
      originalAction = references.confirmationActionTypes.get(proposal.payload.confirmationRef);
    } catch {
      throw confirmationMetadataError();
    }
    const schema = originalAction === undefined || originalAction === 'confirmation.resolve'
      ? undefined
      : getActionPayloadSchema(originalAction);
    if (schema === undefined) throw confirmationMetadataError();
    if (originalAction === 'health_event.composite_record') {
      let modifiedPayload: CompositeHealthEventPayload;
      try {
        modifiedPayload = parseOrThrow(
          ACTION_PAYLOAD_SCHEMAS['health_event.composite_record'],
          proposal.payload.modifiedPayload,
        );
      } catch {
        throw new SafeError({
          code: 'CONFIRMATION_MODIFICATION_INVALID',
          category: 'protocol',
          retryable: false,
          userMessage: '修改后的待确认内容格式无效。',
          adminMessage: 'Modified confirmation payload does not match the original action schema.',
        });
      }
      assertCompositeMemberPayload(modifiedPayload);
      continue;
    }
    try {
      parseOrThrow(schema, proposal.payload.modifiedPayload);
    } catch {
      throw new SafeError({
        code: 'CONFIRMATION_MODIFICATION_INVALID',
        category: 'protocol',
        retryable: false,
        userMessage: '修改后的待确认内容格式无效。',
        adminMessage: 'Modified confirmation payload does not match the original action schema.',
      });
    }
  }
}

export function parseModelTurnOutput(value: unknown, references: ModelTurnReferences): ModelTurnOutput {
  if (references === undefined) {
    throw new SafeError({
      code: 'REFERENCE_CONTEXT_REQUIRED',
      category: 'protocol',
      retryable: false,
      userMessage: '模型输出缺少可信引用上下文。',
      adminMessage: 'Trusted ModelTurn references are required.',
    });
  }
  const output = parseOrThrow(ModelTurnOutputSchema, value);
  if (output.kind === 'tool_requests') {
    assertUniqueKeys(output.requests.map(({ requestKey }) => requestKey), 'TOOL_REQUEST_KEY_DUPLICATE');
    return output;
  }
  if (output.kind === 'action_proposals') {
    assertUniqueKeys(output.proposals.map(({ proposalKey }) => proposalKey), 'ACTION_PROPOSAL_KEY_DUPLICATE');
    assertCompositeMemberRelations(output);

    const memberRefs: string[] = [];
    const confirmationRefs: string[] = [];
    const targetRefs: string[] = [];
    const embeddedEvidenceRefs: string[] = [];
    collectReferences(output.proposals, new Set([
      'memberRef',
      'relatedMemberRefs',
      'applicableMemberRefs',
      'recipientMemberRef',
    ]), memberRefs);
    collectReferences(output.proposals, new Set(['confirmationRef']), confirmationRefs);
    collectReferences(output.proposals, new Set(['targetRef', 'relatedEventRef']), targetRefs);
    collectReferences(output.proposals, new Set(['explicitSharingEvidenceRef']), embeddedEvidenceRefs);

    assertReferences(memberRefs, references.memberRefs, 'MEMBER_REFERENCE_INVALID', 'Action contains an unknown member reference.');
    assertReferences(confirmationRefs, references.confirmationRefs, 'CONFIRMATION_REFERENCE_INVALID', 'Action contains an unknown confirmation reference.');
    assertReferences(targetRefs, references.targetRefs, 'TARGET_REFERENCE_INVALID', 'Action contains an unknown target reference.');
    assertReferences(
      [...output.proposals.flatMap(({ sourceRefs }) => sourceRefs), ...embeddedEvidenceRefs],
      references.evidenceRefs,
      'EVIDENCE_REFERENCE_INVALID',
      'Action contains an unknown evidence reference.',
    );
    assertConfirmationModifications(output, references);
    return output;
  }
  assertReferences(output.message.evidenceRefs, references.evidenceRefs, 'EVIDENCE_REFERENCE_INVALID', 'Reply contains an unknown evidence reference.');
  assertReferences(output.message.receiptRefs, new Set([...references.receiptRefs, ...(references.previousReceiptRefs ?? [])]), 'RECEIPT_REFERENCE_INVALID', 'Reply contains an unknown receipt reference.');
  if ([...references.receiptRefs].some(ref => !output.message.receiptRefs.includes(ref))) {
    throw new SafeError({
      code: 'RECEIPT_REFERENCE_COVERAGE_INVALID',
      category: 'protocol',
      retryable: false,
      userMessage: '模型回复未覆盖全部动作结果。',
      adminMessage: 'Final reply receipt references must exactly cover the trusted receipt set.',
    });
  }
  return output;
}

export { MODEL_TURN_SCHEMA_VERSION };
