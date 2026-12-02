import { assertExpectedVersion, assertTemporalRange, hasExplicitSharingIntent, reject, requiresConfirmation } from '../../../domain/src';
import type { ActionProposal } from '../../../contracts/src/actions';
import type { JsonValue } from '../../../contracts/src/common';
import { all, audit, createConfirmation, executeService, fingerprint, invalidateSummaries, members, receipt, type CommandContext, type ServiceDependencies } from '../ports/context';
import type { MemoriesRecord, MemoryVersionsRecord } from '../ports/records';
import { addSuppressions, assertNotSuppressed } from './suppression';
export function memoryValidity(validFrom: Extract<ActionProposal, { action: 'memory.propose' }>['payload']['validFrom']) {
  if (validFrom) {
    assertTemporalRange(validFrom);
    if (!validFrom.start || validFrom.precision === 'unknown') reject('MEMORY_VALIDITY_NOT_RESOLVED');
  }
  return { effectiveFrom: validFrom?.start ? new Date(validFrom.start) : null, effectiveUntil: validFrom?.end ? new Date(validFrom.end) : null };
}
export async function memorySources(context: CommandContext, versionId: string, sourceIds: readonly string[], usageRole: 'original_statement' | 'correction_basis' | 'user_confirmation'): Promise<void> {
  for (const sourceItemId of new Set(sourceIds)) await context.repositories.memoryVersionSources.create(context.actor.householdId, { memoryVersionId: versionId, sourceItemId, usageRole });
}
export async function suppressVersion(context: CommandContext, memory: MemoriesRecord, version: MemoryVersionsRecord, reason: string): Promise<void> {
  const r = context.repositories; const home = context.actor.householdId;
  const allSources = await all(r.memoryVersionSources, home);
  const sourceIds = allSources.filter((row) => row.memoryVersionId === version.id).map((row) => row.sourceItemId);
  const memberIds = (await all(r.memoryMembers, home)).filter((row) => row.memoryId === memory.id).map((row) => row.memberId);
  await addSuppressions(context, { memberIds, sourceIds, memoryId: memory.id, memoryType: memory.memoryType, content: version.contentJson, scope: 'memory' }, reason);
}
export async function appendMemoryVersion(context: CommandContext, memory: MemoriesRecord, current: MemoryVersionsRecord, content: JsonValue, confirmationStatus: MemoryVersionsRecord['confirmationStatus'], reason: string, usageRole: 'correction_basis' | 'user_confirmation', validity?: ReturnType<typeof memoryValidity>) {
  const r = context.repositories; const home = context.actor.householdId;
  const version = await r.memoryVersions.create(home, { memoryId: memory.id, versionNo: current.versionNo + 1, schemaVersion: 1, contentJson: content, normalizedText: JSON.stringify(content), recordedByMemberId: context.actor.operatorMemberId, statementKind: current.statementKind, confirmationStatus, effectiveFrom: current.effectiveFrom, effectiveUntil: current.effectiveUntil, ...validity, changeReason: reason });
  const previous = (await all(r.memoryVersionSources, home)).filter((row) => row.memoryVersionId === current.id);
  const inherited = fingerprint(current.contentJson) === fingerprint(content) ? previous : [];
  for (const source of inherited) await r.memoryVersionSources.create(home, { memoryVersionId: version.id, sourceItemId: source.sourceItemId, usageRole: source.usageRole });
  for (const sourceItemId of context.command.proposal.sourceRefs) if (!inherited.some((row) => row.sourceItemId === sourceItemId && row.usageRole === usageRole)) await r.memoryVersionSources.create(home, { memoryVersionId: version.id, sourceItemId, usageRole });
  await r.memories.update(home, memory.id, { currentVersionId: version.id, status: confirmationStatus === 'effective' ? 'active' : confirmationStatus === 'withdrawn' ? 'withdrawn' : confirmationStatus === 'rejected' ? 'rejected' : 'pending' });
  await invalidateSummaries(context, { memoryVersionId: current.id });
  return version;
}
async function handle(context: CommandContext) {
  const { repositories: r, actor, command: { proposal: p } } = context; const home = actor.householdId;
  if (p.action === 'family_knowledge.propose') {
    const payload = p.payload;
    if (!p.sourceRefs.includes(payload.explicitSharingEvidenceRef)) reject('SHARING_EVIDENCE_REQUIRED');
    const source = await r.sourceItems.findByIdIncludingHistory(home, payload.explicitSharingEvidenceRef);
    const message = await r.messages.findByIdIncludingHistory(home, context.command.sourceMessageId);
    if (!source || source.sourceKind !== 'message' || source.messageId !== context.command.sourceMessageId || !message || message.role !== 'user' || message.operatorMemberId !== actor.operatorMemberId || message.conversationId !== context.command.conversationId || !hasExplicitSharingIntent(message.originalText ?? '')) reject('EXPLICIT_SHARING_REQUIRED', 'permission');
    if (payload.applicableMemberRefs) await members(context, payload.applicableMemberRefs);
    const knowledgeId = context.dependencies.newId(); const versionId = context.dependencies.newId();
    const pending = !context.dependencies.directRecording && (requiresConfirmation({ kind: 'family_knowledge', content: payload.content }));
    await r.familyKnowledge.create(home, { knowledgeType: 'explicit_statement', currentVersionId: versionId, status: pending ? 'pending' : 'active' }, knowledgeId);
    await r.familyKnowledgeVersions.create(home, { familyKnowledgeId: knowledgeId, versionNo: 1, schemaVersion: 1, contentJson: payload.content, normalizedText: JSON.stringify(payload.content), recordedByMemberId: actor.operatorMemberId, confirmationStatus: pending ? 'pending_confirmation' : 'effective', sharingIntent: 'explicit_user_request' }, versionId);
    for (const memberId of payload.applicableMemberRefs ?? []) await r.familyKnowledgeApplicableMembers.create(home, { familyKnowledgeId: knowledgeId, memberId });
    for (const sourceItemId of p.sourceRefs) await r.familyKnowledgeVersionSources.create(home, { familyKnowledgeVersionId: versionId, sourceItemId, usageRole: 'original_statement' });
    await audit(context, 'family_knowledge', knowledgeId);
    return receipt(context, knowledgeId, 1, pending ? await createConfirmation(context, 'family_knowledge', knowledgeId, 1) : undefined);
  }
  if (p.action === 'memory.propose') {
    const payload = p.payload;
    await members(context, payload.relatedMemberRefs);
    await assertNotSuppressed(context, { memberIds: payload.relatedMemberRefs, sourceIds: p.sourceRefs, memoryType: payload.memoryKind, content: payload.content, scope: 'memory' });
    const pending = !context.dependencies.directRecording && (requiresConfirmation({ kind: payload.memoryKind, content: payload.content, sensitivity: payload.sensitivity }));
    const memoryId = context.dependencies.newId(); const versionId = context.dependencies.newId();
    await r.memories.create(home, { primaryMemberId: payload.relatedMemberRefs.length === 1 ? payload.relatedMemberRefs[0]! : null, memoryType: payload.memoryKind, currentVersionId: versionId, status: pending ? 'pending' : 'active' }, memoryId);
    await r.memoryVersions.create(home, { memoryId, versionNo: 1, schemaVersion: payload.contentSchemaVersion, contentJson: payload.content, normalizedText: JSON.stringify(payload.content), recordedByMemberId: actor.operatorMemberId, statementKind: payload.relatedMemberRefs.every((id) => id === actor.operatorMemberId) ? 'self_report' : 'family_report', confirmationStatus: pending ? 'pending_confirmation' : 'effective', ...memoryValidity(payload.validFrom) }, versionId);
    for (const memberId of payload.relatedMemberRefs) await r.memoryMembers.create(home, { memoryId, memberId });
    await memorySources(context, versionId, p.sourceRefs, 'original_statement');
    await audit(context, 'memory', memoryId);
    return receipt(context, memoryId, 1, pending ? await createConfirmation(context, 'memory', memoryId, 1) : undefined);
  }
  if (p.action !== 'memory.correct' && p.action !== 'memory.retract') return reject('UNSUPPORTED_ACTION');
  const memory = await r.memories.lockByIdIncludingHistory(home, p.payload.target.targetRef);
  if (!memory) return reject('MEMORY_NOT_FOUND');
  const current = await r.memoryVersions.findByIdIncludingHistory(home, memory.currentVersionId);
  if (!current) return reject('MEMORY_VERSION_NOT_FOUND');
  if (current.recordedByMemberId !== actor.operatorMemberId && actor.role !== 'admin') reject('MEMORY_FORBIDDEN', 'permission');
  assertExpectedVersion(p.payload.target.expectedVersion, current.versionNo);
  if (memory.status === 'withdrawn' || memory.status === 'rejected' || memory.status === 'superseded') reject('MEMORY_NOT_EDITABLE', 'conflict');
  await suppressVersion(context, memory, current, p.payload.reason);
  const wasCritical = (await all(r.confirmationRequests, home)).some((request) => request.objectType === 'memory' && request.candidateObjectId === memory.id && request.reason === 'critical_fact');
  const pending = !context.dependencies.directRecording && (p.action === 'memory.correct' && (wasCritical || requiresConfirmation({ kind: memory.memoryType, content: p.payload.content }) || requiresConfirmation({ kind: memory.memoryType, content: current.contentJson })));
  const version = await appendMemoryVersion(context, memory, current, p.action === 'memory.correct' ? p.payload.content : current.contentJson, p.action === 'memory.retract' ? 'withdrawn' : pending ? 'pending_confirmation' : 'effective', p.payload.reason, 'correction_basis');
  await audit(context, 'memory', memory.id);
  return receipt(context, memory.id, version.versionNo, pending ? await createConfirmation(context, 'memory', memory.id, version.versionNo) : undefined);
}
export function createMemoryService(dependencies: ServiceDependencies) { return { execute: executeService(dependencies, ['memory.propose', 'memory.correct', 'memory.retract', 'family_knowledge.propose'], handle) }; }
export type MemoryService = ReturnType<typeof createMemoryService>;
