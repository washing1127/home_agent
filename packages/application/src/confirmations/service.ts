import { Type } from '@sinclair/typebox';
import { ACTION_PAYLOAD_SCHEMAS, ActionProposalSchema, ExecutionReceiptSchema, type ActionProposal } from '../../../contracts/src/actions';
import { parseOrThrow, StrictObject, UUIDSchema, type JsonValue } from '../../../contracts/src/common';
import { assertExpectedVersion, assertPendingConfirmation, decisionStatuses, reject, assertTemporalRange } from '../../../domain/src';
import { all, audit, executeService, fingerprint, json, members, receipt, type CommandContext, type ServiceDependencies } from '../ports/context';
import { appendMemoryVersion, memoryValidity, suppressVersion } from '../memories/service';
import { appendReminderVersion, reminderSources, scheduleValues } from '../reminders/service';
import { eventSources, eventValues, reviseEvent, suppressEvent } from '../health-events/service';
const SnapshotSchema = StrictObject({ proposal: ActionProposalSchema, expectedVersion: Type.Integer({ minimum: 1 }), sourceMessageId: UUIDSchema, requiredResponseAfterSequence: Type.String({ pattern: '^[0-9]+$' }) });
const sameMembers = (first: readonly string[], second: readonly string[]) => JSON.stringify([...first].sort()) === JSON.stringify([...second].sort());
async function resolveObject(context: CommandContext, objectType: string, objectId: string, expectedVersion: number, candidate: ActionProposal, decision: 'approve' | 'modify' | 'reject') {
  const { repositories: r, actor } = context; const home = actor.householdId;
  if (objectType === 'memory') {
    const memory = await r.memories.lockByIdIncludingHistory(home, objectId);
    if (!memory || memory.status !== 'pending') return reject('MEMORY_NOT_PENDING', 'conflict');
    const current = await r.memoryVersions.findByIdIncludingHistory(home, memory.currentVersionId);
    if (!current) return reject('MEMORY_VERSION_NOT_FOUND');
    assertExpectedVersion(expectedVersion, current.versionNo);
    let content: JsonValue;
    if (candidate.action === 'memory.propose') {
      const related = (await all(r.memoryMembers, home)).filter((row) => row.memoryId === objectId).map((row) => row.memberId);
      if (!sameMembers(related, candidate.payload.relatedMemberRefs) || memory.memoryType !== candidate.payload.memoryKind) reject('CONFIRMATION_SUBJECT_CHANGE');
      await members(context, related);
      content = candidate.payload.content;
    } else if (candidate.action === 'memory.correct') {
      if (candidate.payload.target.targetRef !== objectId) reject('CONFIRMATION_TARGET_CHANGE');
      content = candidate.payload.content;
    } else return reject('CONFIRMATION_TYPE_MISMATCH');
    if (decision !== 'approve') await suppressVersion(context, memory, current, `confirmation.${decision}`);
    const version = await appendMemoryVersion(context, memory, current, content, decision === 'reject' ? 'rejected' : 'effective', `confirmation.${decision}`, 'user_confirmation', candidate.action === 'memory.propose' ? memoryValidity(candidate.payload.validFrom) : undefined);
    return receipt(context, objectId, version.versionNo);
  }
  if (objectType === 'reminder') {
    if (candidate.action !== 'reminder.propose') return reject('CONFIRMATION_TYPE_MISMATCH');
    const reminder = await r.reminders.lockByIdIncludingHistory(home, objectId);
    if (!reminder || reminder.status !== 'pending_confirmation') return reject('REMINDER_NOT_PENDING', 'conflict');
    if (reminder.recipientMemberId !== actor.operatorMemberId || candidate.payload.recipientMemberRef !== actor.operatorMemberId) reject('REMINDER_RECIPIENT_FORBIDDEN', 'permission');
    if (candidate.payload.applicableMemberRefs) await members(context, candidate.payload.applicableMemberRefs);
    const current = await r.reminderVersions.findByIdIncludingHistory(home, reminder.currentVersionId);
    if (!current) return reject('REMINDER_VERSION_NOT_FOUND');
    assertExpectedVersion(expectedVersion, current.versionNo);
    const values = scheduleValues(candidate.payload.schedule, candidate.payload.timezone);
    const version = await appendReminderVersion(context, reminder, { content: candidate.payload.content, timezone: candidate.payload.timezone, ...values, status: decision === 'reject' ? 'cancelled' : 'active', nextTriggerAt: decision === 'reject' ? null : values.nextTriggerAt }, `confirmation.${decision}`);
    await reminderSources(context, objectId, 'user_confirmation');
    const result = receipt(context, objectId, version.versionNo);
    if (candidate.payload.applicableMemberRefs) result.result!.summary += `适用于${candidate.payload.applicableMemberRefs.length}名成员，成员范围见原确认请求。`;
    return result;
  }
  if (objectType === 'family_knowledge') {
    if (candidate.action !== 'family_knowledge.propose') return reject('CONFIRMATION_TYPE_MISMATCH');
    const knowledge = await r.familyKnowledge.lockByIdIncludingHistory(home, objectId);
    if (!knowledge || knowledge.status !== 'pending') return reject('KNOWLEDGE_NOT_PENDING', 'conflict');
    const current = await r.familyKnowledgeVersions.findByIdIncludingHistory(home, knowledge.currentVersionId);
    if (!current) return reject('KNOWLEDGE_VERSION_NOT_FOUND');
    assertExpectedVersion(expectedVersion, current.versionNo);
    const applicable = (await all(r.familyKnowledgeApplicableMembers, home)).filter((row) => row.familyKnowledgeId === objectId).map((row) => row.memberId);
    if (!sameMembers(applicable, candidate.payload.applicableMemberRefs ?? [])) reject('CONFIRMATION_SUBJECT_CHANGE');
    const version = await r.familyKnowledgeVersions.create(home, { familyKnowledgeId: objectId, versionNo: current.versionNo + 1, schemaVersion: 1, contentJson: candidate.payload.content, normalizedText: JSON.stringify(candidate.payload.content), recordedByMemberId: actor.operatorMemberId, confirmationStatus: decision === 'reject' ? 'rejected' : 'effective', sharingIntent: current.sharingIntent, changeReason: `confirmation.${decision}` });
    const prior = (await all(r.familyKnowledgeVersionSources, home)).filter((row) => row.familyKnowledgeVersionId === current.id);
    for (const source of prior) await r.familyKnowledgeVersionSources.create(home, { familyKnowledgeVersionId: version.id, sourceItemId: source.sourceItemId, usageRole: source.usageRole });
    for (const sourceItemId of context.command.proposal.sourceRefs) await r.familyKnowledgeVersionSources.create(home, { familyKnowledgeVersionId: version.id, sourceItemId, usageRole: 'user_confirmation' });
    await r.familyKnowledge.update(home, objectId, { currentVersionId: version.id, status: decision === 'reject' ? 'rejected' : 'active' });
    return receipt(context, objectId, version.versionNo);
  }
  if (objectType === 'health_event') {
    const event = await r.healthEvents.lockByIdIncludingHistory(home, objectId);
    if (!event || event.confirmationStatus !== 'pending_confirmation') return reject('EVENT_NOT_PENDING', 'conflict');
    assertExpectedVersion(expectedVersion, event.currentRevisionNo);
    const related = (await all(r.healthEventMembers, home)).filter((row) => row.healthEventId === objectId).map((row) => row.memberId);
    await members(context, related);
    let changes: Parameters<typeof reviseEvent>[2];
    if (candidate.action === 'health_event.record' || candidate.action === 'health_event.composite_record') {
      const payload = candidate.action === 'health_event.record' ? candidate.payload : parseOrThrow(ACTION_PAYLOAD_SCHEMAS['health_event.record'], { ...candidate.payload.commonEvent, eventState: 'occurred' });
      if (!sameMembers(related, payload.relatedMemberRefs) || payload.eventKind !== event.eventKind || payload.statementKind !== event.statementKind || (payload.occurredAt.timezone && payload.occurredAt.timezone !== event.timezone)) reject('CONFIRMATION_SUBJECT_CHANGE');
      const values = eventValues(payload,event.timezone,candidate.action==='health_event.composite_record'?candidate.payload.memberDetails.map(detail=>detail.details):[]);
      changes = { eventDataJson: values.eventDataJson, normalizedText: values.normalizedText, keywords: values.keywords, occurredStartAt: values.occurredStartAt ?? null, occurredEndAt: values.occurredEndAt ?? null, timePrecision: values.timePrecision, originalTimeExpression: values.originalTimeExpression ?? null, eventState: values.eventState };
    } else if (candidate.action === 'health_event.correct') {
      const change = candidate.payload.replace;
      if (change.relatedMemberRefs && !sameMembers(related, change.relatedMemberRefs)) reject('CONFIRMATION_SUBJECT_CHANGE');
      const payload = parseOrThrow(ACTION_PAYLOAD_SCHEMAS['health_event.record'], {
        relatedMemberRefs: related, eventKind: event.eventKind, eventState: change.eventState ?? event.eventState,
        occurredAt: change.occurredAt ?? { originalExpression: event.originalTimeExpression ?? '未知时间', precision: event.timePrecision, timezone: event.timezone, ...(event.occurredStartAt ? { start: event.occurredStartAt.toISOString() } : {}), ...(event.occurredEndAt ? { end: event.occurredEndAt.toISOString() } : {}) },
        statementKind: event.statementKind, detailsSchemaVersion: 1, details: change.details ?? event.eventDataJson,
      });
      if (payload.occurredAt.timezone && payload.occurredAt.timezone !== event.timezone) reject('CONFIRMATION_TIMEZONE_CHANGE');
      const retainedDetails=(await all(r.healthEventMemberDetails,home)).filter(row=>row.healthEventId===objectId);
      const values = eventValues(payload, event.timezone,retainedDetails.map(row=>row.detailJson));
      changes = { eventDataJson: values.eventDataJson, normalizedText: values.normalizedText, keywords: values.keywords, eventState: values.eventState, occurredStartAt: values.occurredStartAt ?? null, occurredEndAt: values.occurredEndAt ?? null, timePrecision: values.timePrecision, originalTimeExpression: values.originalTimeExpression ?? null };
    } else return reject('CONFIRMATION_TYPE_MISMATCH');
    if (decision !== 'approve') await suppressEvent(context, event, `confirmation.${decision}`);
    const confirmationStatus: 'rejected' | 'effective' = decision === 'reject' ? 'rejected' : 'effective';
    const details = (await all(r.healthEventMemberDetails, home)).filter((row) => row.healthEventId === objectId);
    if (candidate.action === 'health_event.composite_record' && !sameMembers(details.map((row) => row.memberId), candidate.payload.memberDetails.map((row) => row.memberRef))) reject('CONFIRMATION_DETAIL_CHANGE');
    const updatedDetails = details.map((detail) => {
      const modified = candidate.action === 'health_event.composite_record' ? candidate.payload.memberDetails.find((row) => row.memberRef === detail.memberId) : undefined;
      const time = modified?.occurredAt;
      if (time) assertTemporalRange(time);
      return { ...detail, confirmationStatus, currentRevisionNo: detail.currentRevisionNo + 1, ...(modified ? { detailJson: modified.details } : {}), ...(time ? { occurredStartAt: time.start ? new Date(time.start) : null, occurredEndAt: time.end ? new Date(time.end) : null, timePrecision: time.precision } : {}) };
    });
    const version = await reviseEvent(context, event, { ...changes, confirmationStatus }, `confirmation.${decision}`, updatedDetails);
    for (const detail of updatedDetails) await r.healthEventMemberDetails.update(home, detail.id, { confirmationStatus: detail.confirmationStatus, currentRevisionNo: detail.currentRevisionNo, detailJson: detail.detailJson, occurredStartAt: detail.occurredStartAt, occurredEndAt: detail.occurredEndAt, timePrecision: detail.timePrecision });
    await eventSources(context, objectId, 'user_confirmation');
    return receipt(context, objectId, version);
  }
  return reject('UNSUPPORTED_CONFIRMATION_OBJECT');
}
async function handle(context: CommandContext) {
  const { repositories: r, actor, command: { proposal: p } } = context; const home = actor.householdId;
  if (p.action !== 'confirmation.resolve') return reject('UNSUPPORTED_ACTION');
  const sources = await Promise.all(p.sourceRefs.map((id) => r.sourceItems.findByIdIncludingHistory(home, id)));
  if (!sources.some((source) => source?.messageId === context.command.sourceMessageId && (source.sourceKind === 'message' || source.sourceKind === 'user_confirmation'))) reject('CONFIRMATION_RESPONSE_SOURCE_REQUIRED');
  const request = await r.confirmationRequests.lockByIdIncludingHistory(home, p.payload.confirmationRef);
  if (!request || request.operatorMemberId !== actor.operatorMemberId || request.conversationId !== context.command.conversationId) reject('CONFIRMATION_FORBIDDEN', 'permission');
  const snapshot = parseOrThrow(SnapshotSchema, request.displaySnapshotJson);
  const responseMessage = await r.messages.findByIdIncludingHistory(home, context.command.sourceMessageId);
  if (!responseMessage || responseMessage.id === snapshot.sourceMessageId || BigInt(responseMessage.sequenceNo) <= BigInt(snapshot.requiredResponseAfterSequence)) reject('NEW_CONFIRMATION_RESPONSE_REQUIRED');
  const scope = `confirmation:${request.id}`;
  const hash = fingerprint(p.payload);
  const previous = (await all(r.idempotencyRecords, home)).find((row) => row.scope === scope && row.idempotencyKey === 'decision');
  if (previous) {
    if (previous.requestFingerprint !== hash) reject('CONFIRMATION_DECISION_CONFLICT', 'conflict');
    return parseOrThrow(ExecutionReceiptSchema, previous.responseSummaryJson);
  }
  assertPendingConfirmation(request.status, request.expiresAt, context.dependencies.now());
  const candidate = p.payload.decision === 'modify' ? parseOrThrow(ActionProposalSchema, { ...snapshot.proposal, payload: p.payload.modifiedPayload }) : snapshot.proposal;
  if (p.payload.decision === 'modify') {
    if (candidate.action === 'memory.correct' && snapshot.proposal.action === 'memory.correct' && candidate.payload.reason !== snapshot.proposal.payload.reason) reject('CONFIRMATION_FIELD_CHANGE_UNSUPPORTED');
    if (candidate.action === 'health_event.record' && snapshot.proposal.action === 'health_event.record' && candidate.payload.relatedEventRef !== snapshot.proposal.payload.relatedEventRef) reject('CONFIRMATION_FIELD_CHANGE_UNSUPPORTED');
    if (candidate.action === 'health_event.correct' && snapshot.proposal.action === 'health_event.correct' && candidate.payload.correctionReason !== snapshot.proposal.payload.correctionReason) reject('CONFIRMATION_FIELD_CHANGE_UNSUPPORTED');
  }
  if (candidate.action === 'family_knowledge.propose' && snapshot.proposal.action === 'family_knowledge.propose' && candidate.payload.explicitSharingEvidenceRef !== snapshot.proposal.payload.explicitSharingEvidenceRef) reject('SHARING_EVIDENCE_CHANGE');
  if ('target' in candidate.payload && 'target' in snapshot.proposal.payload && fingerprint(candidate.payload.target) !== fingerprint(snapshot.proposal.payload.target)) reject('CONFIRMATION_TARGET_CHANGE');
  if (candidate.action === 'reminder.propose' && snapshot.proposal.action === 'reminder.propose' && !sameMembers(candidate.payload.applicableMemberRefs ?? [], snapshot.proposal.payload.applicableMemberRefs ?? [])) reject('CONFIRMATION_SUBJECT_CHANGE');
  const responseSourceRefs = sources.filter((source) => source?.messageId === context.command.sourceMessageId).map((source) => source!.id);
  const responseContext: CommandContext = { ...context, command: { ...context.command, proposal: { ...p, sourceRefs: responseSourceRefs } } };
  const result = await resolveObject(responseContext, request.objectType, request.candidateObjectId, snapshot.expectedVersion, candidate, p.payload.decision);
  await r.confirmationRequests.update(home, request.id, { status: decisionStatuses[p.payload.decision], respondedAt: context.dependencies.now(), responseMessageId: context.command.sourceMessageId });
  await r.idempotencyRecords.create(home, { scope, idempotencyKey: 'decision', requestFingerprint: hash, status: 'succeeded', businessRecordType: request.objectType, businessRecordId: request.candidateObjectId, responseSummaryJson: json(result), expiryPolicy: 'retain_permanently' });
  await audit(responseContext, request.objectType, request.candidateObjectId);
  return result;
}
export function createConfirmationService(dependencies: ServiceDependencies) { return { execute: executeService(dependencies, ['confirmation.resolve'], handle) }; }
export type ConfirmationService = ReturnType<typeof createConfirmationService>;
