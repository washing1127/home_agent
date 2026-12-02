import { createHash } from 'node:crypto';
import { Type, type Static } from '@sinclair/typebox';
import { ActionProposalSchema, ExecutionReceiptSchema, type ExecutionReceipt } from '../../../contracts/src/actions';
import { JsonValueSchema, parseOrThrow, SafeIdentifierSchema, StrictObject, UUIDSchema, type JsonValue } from '../../../contracts/src/common';
import { SafeError } from '../../../contracts/src/errors';
import { assertActor, reject, type ActorContext } from '../../../domain/src';
import type { ReadRepository, Repositories, UnitOfWork } from './repositories';

export interface ServiceDependencies { unitOfWork: UnitOfWork; newId: () => string; now: () => Date; /** Trusted application policy; never read from model payloads. */ directRecording?: boolean }
const ActorSchema = StrictObject({ householdId: UUIDSchema, operatorMemberId: UUIDSchema, role: Type.Union([Type.Literal('member'), Type.Literal('admin')]), timezone: Type.String({ minLength: 1, maxLength: 64 }) });
const CommandSchema = StrictObject({ proposal: ActionProposalSchema, idempotencyKey: SafeIdentifierSchema, conversationId: UUIDSchema, sourceMessageId: UUIDSchema, runId: UUIDSchema });
export type BusinessCommand = Static<typeof CommandSchema>;
/** Only an authenticated ingress / future ActionExecutor may supply this separate argument. */
export interface TrustedAuthorization {
  readonly explicitUserIntent?: { readonly kind: 'reminder.modify'; readonly operatorMemberId: string; readonly sourceMessageId: string; readonly targetRef: string };
}
export interface CommandContext { repositories: Repositories; actor: ActorContext; command: BusinessCommand; dependencies: ServiceDependencies; authorization: TrustedAuthorization }
export type CommandHandler = (context: CommandContext) => Promise<ExecutionReceipt>;
export function json(value: unknown): JsonValue { return parseOrThrow(JsonValueSchema, JSON.parse(JSON.stringify(value)) as unknown); }
export function fingerprint(value: unknown): string {
  function canonical(input: unknown): unknown {
    if (Array.isArray(input)) return input.map(canonical);
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
    return input;
  }
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
export async function all<Row>(repository: ReadRepository<Row>, householdId: string): Promise<Row[]> {
  const rows: Row[] = [];
  let after: string | undefined;
  do {
    const page = await repository.listIncludingHistory(householdId, { limit: 100, ...(after ? { after } : {}) });
    rows.push(...page.items);
    after = page.nextCursor ?? undefined;
  } while (after);
  return rows;
}
export async function activeActor(repositories: Repositories, input: ActorContext): Promise<ActorContext> {
  const actor = parseOrThrow(ActorSchema, input);
  // Serializes this operator's commands, including the first attempt of a new idempotency key.
  assertActor(actor, await repositories.members.lockByIdIncludingHistory(actor.householdId, actor.operatorMemberId));
  return actor;
}
export async function members(context: CommandContext, ids: readonly string[]): Promise<void> {
  if (!ids.length || new Set(ids).size !== ids.length) reject('INVALID_MEMBERS');
  for (const id of ids) {
    parseOrThrow(UUIDSchema, id);
    const member = await context.repositories.members.findByIdIncludingHistory(context.actor.householdId, id);
    if (!member || member.status !== 'active') reject('MEMBER_NOT_AVAILABLE');
  }
}
export async function ownedConversation(repositories: Repositories, actor: ActorContext, conversationId: string): Promise<void> {
  const conversation = await repositories.conversations.findByIdIncludingHistory(actor.householdId, conversationId);
  if (!conversation || conversation.ownerMemberId !== actor.operatorMemberId) reject('CONVERSATION_FORBIDDEN', 'permission');
}
export async function sourceBoundary(context: CommandContext): Promise<void> {
  const { repositories: r, actor, command: c } = context;
  await ownedConversation(r, actor, c.conversationId);
  const message = await r.messages.findByIdIncludingHistory(actor.householdId, c.sourceMessageId);
  if (!message || message.role !== 'user' || message.conversationId !== c.conversationId || message.operatorMemberId !== actor.operatorMemberId) reject('MESSAGE_FORBIDDEN', 'permission');
  for (const id of c.proposal.sourceRefs) {
    parseOrThrow(UUIDSchema, id);
    const source = await r.sourceItems.findByIdIncludingHistory(actor.householdId, id);
    if (!source) reject('SOURCE_NOT_AVAILABLE', 'permission');
    if (source.messageId) {
      const origin = await r.messages.findByIdIncludingHistory(actor.householdId, source.messageId);
      if (!origin || origin.operatorMemberId !== actor.operatorMemberId || origin.conversationId !== c.conversationId || origin.role !== 'user') reject('SOURCE_FORBIDDEN', 'permission');
    }
  }
}
export function receipt(context: CommandContext, objectRef: string, currentVersion: number, confirmationRef?: string): ExecutionReceipt {
  return {
    receiptRef: context.dependencies.newId(), proposalKey: context.command.proposal.proposalKey, action: context.command.proposal.action,
    status: confirmationRef ? 'needs_confirmation' : 'succeeded',
    result: { objectRef, currentVersion, summary: confirmationRef ? '已保存待确认内容。' : '操作已完成。' },
    ...(confirmationRef ? { confirmation: { confirmationRef, prompt: '请确认、修改或拒绝这项内容。', allowedResponses: ['approve', 'modify', 'reject'] } } : {}),
  };
}
export async function audit(context: CommandContext, targetType: string, targetId: string, operationType = context.command.proposal.action): Promise<void> {
  await context.repositories.auditEvents.create(context.actor.householdId, { operatorMemberId: context.actor.operatorMemberId, operationType, targetType, targetId, sourceItemId: context.command.proposal.sourceRefs[0]!, metadataJson: { sourceMessageId: context.command.sourceMessageId } });
}
export async function createConfirmation(context: CommandContext, objectType: string, objectId: string, version: number): Promise<string> {
  const messages = (await all(context.repositories.messages, context.actor.householdId)).filter((message) => message.conversationId === context.command.conversationId);
  const requiredResponseAfterSequence = messages.reduce((latest, message) => BigInt(message.sequenceNo) > latest ? BigInt(message.sequenceNo) : latest, 0n).toString();
  const row = await context.repositories.confirmationRequests.create(context.actor.householdId, {
    conversationId: context.command.conversationId, operatorMemberId: context.actor.operatorMemberId, objectType, candidateObjectId: objectId,
    reason: objectType === 'reminder' ? 'reminder_creation' : 'critical_fact', schemaVersion: 1,
    displaySnapshotJson: json({ proposal: context.command.proposal, expectedVersion: version, sourceMessageId: context.command.sourceMessageId, requiredResponseAfterSequence }), status: 'pending',
  });
  return row.id;
}
export async function invalidateSummaries(context: CommandContext, target: { memoryVersionId?: string; healthEventId?: string; reminderVersionId?: string }): Promise<void> {
  const r = context.repositories; const home = context.actor.householdId;
  const dependencies = await all(r.summaryDependencies, home);
  const affected = new Set<string>();
  const pending: string[] = [];
  for (const dependency of dependencies) {
    if (Object.entries(target).some(([key, value]) => dependency[key as keyof typeof target] === value)) pending.push(dependency.summaryId);
  }
  while (pending.length) {
    const summaryId = pending.pop()!;
    if (affected.has(summaryId)) continue;
    affected.add(summaryId);
    for (const dependency of dependencies) if (dependency.dependencySummaryId === summaryId) pending.push(dependency.summaryId);
  }
  for (const summaryId of affected) { await r.summaries.update(home, summaryId, { status: 'expired' }); await r.summaryRebuildTasks.enqueue(home, summaryId); }
}
export function executeService(dependencies: ServiceDependencies, actions: readonly string[], handler: CommandHandler) {
  return async (actorInput: ActorContext, input: unknown, authorization: TrustedAuthorization = {}): Promise<ExecutionReceipt> => {
    let command: BusinessCommand | undefined;
    try {
      command = parseOrThrow(CommandSchema, input);
      if (!actions.includes(command.proposal.action)) reject('UNSUPPORTED_ACTION');
      // ActionExecutor resolves temporary model references before this business boundary.
      const payload = command.proposal.payload;
      if ('target' in payload) parseOrThrow(UUIDSchema, payload.target.targetRef);
      if ('confirmationRef' in payload) parseOrThrow(UUIDSchema, payload.confirmationRef);
      if ('relatedEventRef' in payload && payload.relatedEventRef) parseOrThrow(UUIDSchema, payload.relatedEventRef);
      const c = command;
      return await dependencies.unitOfWork(async (repositories) => {
        const actor = await activeActor(repositories, actorInput);
        const context = { repositories, actor, command: c, dependencies, authorization };
        await sourceBoundary(context);
        const scope = `business:${actor.operatorMemberId}`;
        const hash = fingerprint({ action: c.proposal.action, actionVersion: c.proposal.actionVersion, payload: c.proposal.payload, sourceRefs: [...c.proposal.sourceRefs].sort(), conversationId: c.conversationId, sourceMessageId: c.sourceMessageId, runId: c.runId });
        const previous = (await all(repositories.idempotencyRecords, actor.householdId)).find((row) => row.scope === scope && row.idempotencyKey === c.idempotencyKey);
        if (previous) {
          if (previous.requestFingerprint !== hash) reject('IDEMPOTENCY_CONFLICT', 'conflict');
          if (previous.status !== 'succeeded') reject('ACTION_IN_PROGRESS', 'conflict');
          return parseOrThrow(ExecutionReceiptSchema, previous.responseSummaryJson);
        }
        const result = parseOrThrow(ExecutionReceiptSchema, await handler(context));
        await repositories.idempotencyRecords.create(actor.householdId, { scope, idempotencyKey: c.idempotencyKey, requestFingerprint: hash, status: 'succeeded', businessRecordType: c.proposal.action, businessRecordId: result.result?.objectRef ?? null, responseSummaryJson: json(result), expiryPolicy: 'retain_permanently' });
        return result;
      });
    } catch (error) {
      const safe = error instanceof SafeError ? error : new SafeError({ code: 'STORAGE_UNAVAILABLE', category: 'internal', retryable: true, userMessage: '保存暂时失败，请重试。' });
      return { receiptRef: dependencies.newId(), proposalKey: command?.proposal.proposalKey ?? 'invalid', action: command?.proposal.action ?? 'invalid', status: safe.retryable ? 'failed_retryable' : 'rejected', error: { code: safe.code, category: safe.category, retryable: safe.retryable, userMessage: safe.userMessage } };
    }
  };
}
