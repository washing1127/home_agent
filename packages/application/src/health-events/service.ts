import { ACTION_PAYLOAD_SCHEMAS, type ActionProposal } from '../../../contracts/src/actions';
import { parseOrThrow } from '../../../contracts/src/common';
import { assertCompositeMembers, assertExpectedVersion, assertTemporalRange, reject, requiresConfirmation } from '../../../domain/src';
import { all, audit, createConfirmation, executeService, invalidateSummaries, json, members, receipt, type CommandContext, type ServiceDependencies } from '../ports/context';
import { addSuppressions, assertNotSuppressed } from '../memories/suppression';
import { normalizeEventTime, type EventTimeAnchor } from './event-time';
export { normalizeEventTime, type EventTime, type EventTimeAnchor } from './event-time';
import type { HealthEventsRecord, HealthEventMemberDetailsRecord, NewHealthEvents } from '../ports/records';
type EventPayload = Extract<ActionProposal, { action: 'health_event.record' }>['payload'];
const SEARCH_ALIASES:Record<string,string>={temperature:'体温',blood_pressure:'血压',bloodPressure:'血压',weight:'体重',body_weight:'体重',bodyWeight:'体重',height:'身高',diarrhea:'腹泻'};
export function searchFields(details: EventPayload['details'], eventKind: EventPayload['eventKind'], additional:readonly EventPayload['details'][]=[]): { normalizedText: string; keywords: string[] } {
  const keywords: string[] = []; const aliases:string[]=[];
  const seen = new Set<string>();
  const normalize = (value: typeof details): typeof details => {
    if (Array.isArray(value)) return value.map((item) => normalize(item));
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => { const alias=eventKind==='exercise'&&key==='weight'?'负重':SEARCH_ALIASES[key]; if(alias&&!seen.has(alias)){seen.add(alias);keywords.push(alias);aliases.push(alias);} return [key,normalize(value[key]!)]; }));
    if (value !== null) {
      const keyword = String(value).trim(); const valueAlias=SEARCH_ALIASES[keyword]; if(valueAlias&&!seen.has(valueAlias)){seen.add(valueAlias);keywords.push(valueAlias);aliases.push(valueAlias);}
      if (keyword && !seen.has(keyword)) { seen.add(keyword); keywords.push(keyword); }
    }
    return value;
  };
  const normalized=[normalize(details),...additional.map(value=>normalize(value))]; return { normalizedText: `${normalized.map(value=>JSON.stringify(value)).join(' ')} ${aliases.join(' ')}`.trim(), keywords };
}
function eventSuppressionScope(event: Pick<HealthEventsRecord, 'eventKind' | 'eventDataJson' | 'timePrecision' | 'eventState'> & { occurredStartAt?: Date | null; occurredEndAt?: Date | null }, memberIds: readonly string[], sourceIds: readonly string[]) {
  return { memoryType: `health_event:${event.eventKind}`, memberIds, sourceIds, content: event.eventDataJson, scope: { timePrecision: event.timePrecision, start: event.occurredStartAt?.getTime() ?? null, end: event.occurredEndAt?.getTime() ?? null, eventState: event.eventState } };
}
export async function suppressEvent(context: CommandContext, event: HealthEventsRecord, reason: string): Promise<void> {
  const r = context.repositories, home = context.actor.householdId;
  const memberIds = (await all(r.healthEventMembers, home)).filter((row) => row.healthEventId === event.id).map((row) => row.memberId);
  const sourceIds = (await all(r.healthEventSources, home)).filter((row) => row.healthEventId === event.id).map((row) => row.sourceItemId);
  await addSuppressions(context, eventSuppressionScope(event, memberIds, sourceIds), reason);
}
export function eventValues(payload: EventPayload, timezone: string, additional:readonly EventPayload['details'][]=[]): Omit<NewHealthEvents, 'recordedByMemberId' | 'confirmationStatus' | 'currentRevisionNo' | 'normalizedText' | 'keywords'> & { normalizedText: string; keywords: string[] } {
  const time = payload.occurredAt;
  assertTemporalRange(time);
  return { eventKind: payload.eventKind, eventSchemaVersion: payload.detailsSchemaVersion, eventDataJson: payload.details, ...searchFields(payload.details,payload.eventKind,additional), occurredStartAt: time.start ? new Date(time.start) : null, occurredEndAt: time.end ? new Date(time.end) : null, timePrecision: time.precision, originalTimeExpression: time.originalExpression, timezone: time.timezone ?? timezone, eventState: payload.eventState, statementKind: payload.statementKind };
}
export async function eventSources(context: CommandContext, eventId: string, role: 'original_statement' | 'correction_basis' | 'user_confirmation'): Promise<void> {
  const r = context.repositories; const home = context.actor.householdId;
  const previous = await all(r.healthEventSources, home);
  for (const source of context.command.proposal.sourceRefs) if (!previous.some((row) => row.healthEventId === eventId && row.sourceItemId === source && row.usageRole === role)) await r.healthEventSources.create(home, { healthEventId: eventId, sourceItemId: source, usageRole: role });
}
async function eventSnapshot(context: CommandContext, event: HealthEventsRecord) {
  const r = context.repositories, home = context.actor.householdId;
  const relatedMemberIds = (await all(r.healthEventMembers, home)).filter((row) => row.healthEventId === event.id).map((row) => row.memberId);
  const memberDetails = (await all(r.healthEventMemberDetails, home)).filter((row) => row.healthEventId === event.id);
  return { ...event, relatedMemberIds, memberDetails };
}
async function initialRevision(context: CommandContext, event: HealthEventsRecord): Promise<void> {
  await context.repositories.healthEventRevisions.create(context.actor.householdId, { healthEventId: event.id, revisionNo: 1, oldStateJson: null, snapshotJson: json(await eventSnapshot(context, event)), changeReason: 'created', operatorMemberId: context.actor.operatorMemberId, sourceItemId: context.command.proposal.sourceRefs[0]! });
}
export async function reviseEvent(context: CommandContext, current: HealthEventsRecord, changes: Partial<NewHealthEvents>, reason: string, memberDetails?: HealthEventMemberDetailsRecord[]): Promise<number> {
  const r = context.repositories; const home = context.actor.householdId; const revisionNo = current.currentRevisionNo + 1;
  const priorSnapshot = await eventSnapshot(context, current);
  await r.healthEventRevisions.create(home, { healthEventId: current.id, revisionNo, oldStateJson: json(priorSnapshot), snapshotJson: json({ ...priorSnapshot, ...changes, currentRevisionNo: revisionNo, ...(memberDetails ? { memberDetails } : {}) }), changeReason: reason, operatorMemberId: context.actor.operatorMemberId, sourceItemId: context.command.proposal.sourceRefs[0]! });
  await r.healthEvents.update(home, current.id, { ...changes, currentRevisionNo: revisionNo });
  await invalidateSummaries(context, { healthEventId: current.id });
  return revisionNo;
}
function eventReceipt(context: CommandContext, eventKind: string, objectRef: string, currentVersion: number, confirmationRef?: string) {
  const result = receipt(context, objectRef, currentVersion, confirmationRef);
  return { ...result, result: { ...result.result!, eventKind: parseOrThrow(ACTION_PAYLOAD_SCHEMAS['health_event.record'].properties.eventKind, eventKind) } };
}
async function sourceTimeAnchor(context: CommandContext, statementKind: EventPayload['statementKind']): Promise<EventTimeAnchor> {
  const empty = { messageCreatedAt: null, timezone: context.actor.timezone };
  // A relative expression extracted from a document refers to its own context, not upload day.
  if (!['self_report', 'family_report'].includes(statementKind)) return empty;
  const ids = new Set<string>();
  for (const id of context.command.proposal.sourceRefs) {
    const source = await context.repositories.sourceItems.findByIdIncludingHistory(context.actor.householdId, id);
    if (source?.messageId) ids.add(source.messageId);
  }
  const id = ids.has(context.command.sourceMessageId) ? context.command.sourceMessageId : ids.size === 1 ? [...ids][0] : undefined;
  if (!id) return empty;
  const message = await context.repositories.messages.findByIdIncludingHistory(context.actor.householdId, id);
  return message ? { ...empty, messageCreatedAt: message.createdAt.toISOString(), messageText: message.originalText } : empty;
}
async function handle(context: CommandContext) {
  const { repositories: r, actor, command: { proposal: p } } = context; const home = actor.householdId;
  if (p.action === 'health_event.record' || p.action === 'health_event.composite_record') {
    const rawPayload = p.action === 'health_event.record' ? p.payload : parseOrThrow(ACTION_PAYLOAD_SCHEMAS['health_event.record'], { ...p.payload.commonEvent, eventState: 'occurred' });
    const anchor = await sourceTimeAnchor(context, rawPayload.statementKind);
    const payload = { ...rawPayload, occurredAt: normalizeEventTime(rawPayload.occurredAt, anchor) };
    const additionalDetails=p.action==='health_event.composite_record'?p.payload.memberDetails.map(detail=>detail.details):[];
    await members(context, payload.relatedMemberRefs);
    if (payload.statementKind === 'self_report' && payload.relatedMemberRefs.some((id) => id !== actor.operatorMemberId)) reject('STATEMENT_SUBJECT_MISMATCH');
    if (p.action === 'health_event.composite_record') assertCompositeMembers(payload.relatedMemberRefs, p.payload.memberDetails.map((detail) => detail.memberRef));
    await assertNotSuppressed(context, eventSuppressionScope(eventValues(payload, actor.timezone, additionalDetails), payload.relatedMemberRefs, p.sourceRefs));
    const pending = !context.dependencies.directRecording && (requiresConfirmation({ kind: payload.eventKind, content: payload.details, statementKind: payload.statementKind }) || (p.action === 'health_event.composite_record' && p.payload.memberDetails.some((detail) => requiresConfirmation({ kind: payload.eventKind, content: detail.details, statementKind: payload.statementKind }))));
    const event = await r.healthEvents.create(home, { ...eventValues(payload, actor.timezone, additionalDetails), recordedByMemberId: actor.operatorMemberId, confirmationStatus: pending ? 'pending_confirmation' : 'effective', currentRevisionNo: 1 });
    for (const memberId of payload.relatedMemberRefs) await r.healthEventMembers.create(home, { healthEventId: event.id, memberId, relationKind: payload.relatedMemberRefs.length === 1 ? 'subject' : 'participant' });
    if (p.action === 'health_event.composite_record') for (const detail of p.payload.memberDetails) {
      const time = detail.occurredAt ? normalizeEventTime(detail.occurredAt, anchor) : payload.occurredAt;
      assertTemporalRange(time);
      await r.healthEventMemberDetails.create(home, { healthEventId: event.id, memberId: detail.memberRef, detailSchemaVersion: detail.detailSchemaVersion, detailJson: detail.details, occurredStartAt: time.start ? new Date(time.start) : null, occurredEndAt: time.end ? new Date(time.end) : null, timePrecision: time.precision, confirmationStatus: event.confirmationStatus, currentRevisionNo: 1 });
    }
    if (payload.relatedEventRef) {
      if (!await r.healthEvents.findByIdIncludingHistory(home, payload.relatedEventRef)) reject('EVENT_NOT_FOUND');
      await r.healthEventRelations.create(home, { fromEventId: event.id, toEventId: payload.relatedEventRef, relationKind: 'follow_up_of', createdByMemberId: actor.operatorMemberId, sourceItemId: p.sourceRefs[0]!, confirmationStatus: event.confirmationStatus });
    }
    await initialRevision(context, event);
    await eventSources(context, event.id, 'original_statement');
    await audit(context, 'health_event', event.id);
    return eventReceipt(context, event.eventKind, event.id, 1, pending ? await createConfirmation(context, 'health_event', event.id, 1) : undefined);
  }
  if (p.action !== 'health_event.correct' && p.action !== 'health_event.retract') return reject('UNSUPPORTED_ACTION');
  const event = await r.healthEvents.lockByIdIncludingHistory(home, p.payload.target.targetRef);
  if (!event) return reject('EVENT_NOT_FOUND');
  if (event.recordedByMemberId !== actor.operatorMemberId && actor.role !== 'admin') reject('EVENT_FORBIDDEN', 'permission');
  assertExpectedVersion(p.payload.target.expectedVersion, event.currentRevisionNo);
  if (event.confirmationStatus === 'withdrawn' || event.confirmationStatus === 'rejected' || event.supersededByEventId) reject('EVENT_NOT_EDITABLE', 'conflict');
  if (p.action === 'health_event.retract') {
    await suppressEvent(context, event, p.payload.reason);
    const details = (await all(r.healthEventMemberDetails, home)).filter((row) => row.healthEventId === event.id).map((row) => ({ ...row, confirmationStatus: 'withdrawn' as const, currentRevisionNo: row.currentRevisionNo + 1 }));
    const version = await reviseEvent(context, event, { confirmationStatus: 'withdrawn' }, p.payload.reason, details);
    for (const detail of details) await r.healthEventMemberDetails.update(home, detail.id, { confirmationStatus: 'withdrawn', currentRevisionNo: detail.currentRevisionNo });
    await eventSources(context, event.id, 'correction_basis');
    await audit(context, 'health_event', event.id);
    return eventReceipt(context, event.eventKind, event.id, version);
  }
  const change = p.payload.replace;
  const currentMembers = (await all(r.healthEventMembers, home)).filter((row) => row.healthEventId === event.id).map((row) => row.memberId);
  const newMembers = change.relatedMemberRefs ?? currentMembers;
  await members(context, newMembers);
  if (event.statementKind === 'self_report' && newMembers.some((memberId) => memberId !== event.recordedByMemberId)) reject('STATEMENT_SUBJECT_MISMATCH');
  const payload = parseOrThrow(ACTION_PAYLOAD_SCHEMAS['health_event.record'], { relatedMemberRefs: newMembers, eventKind: event.eventKind, occurredAt: change.occurredAt ? normalizeEventTime(change.occurredAt, await sourceTimeAnchor(context, event.statementKind)) : { originalExpression: event.originalTimeExpression ?? '未知时间', precision: event.timePrecision, timezone: event.timezone, ...(event.occurredStartAt ? { start: event.occurredStartAt.toISOString() } : {}), ...(event.occurredEndAt ? { end: event.occurredEndAt.toISOString() } : {}) }, eventState: change.eventState ?? event.eventState, statementKind: event.statementKind, detailsSchemaVersion: 1, details: change.details ?? event.eventDataJson });
  const wasCritical = (await all(r.confirmationRequests, home)).some((request) => request.objectType === 'health_event' && request.candidateObjectId === event.id && request.reason === 'critical_fact');
  const pending = !context.dependencies.directRecording && (wasCritical || requiresConfirmation({ kind: event.eventKind, content: payload.details, statementKind: event.statementKind }) || requiresConfirmation({ kind: event.eventKind, content: event.eventDataJson, statementKind: event.statementKind }));
  const retainedDetails=(await all(r.healthEventMemberDetails,home)).filter(row=>row.healthEventId===event.id&&newMembers.includes(row.memberId));
  const values = eventValues(payload, actor.timezone,retainedDetails.map(row=>row.detailJson));
  await suppressEvent(context, event, p.payload.correctionReason);
  // Membership links are immutable. A subject correction preserves the original event and supersedes it.
  if (JSON.stringify([...newMembers].sort()) !== JSON.stringify([...currentMembers].sort())) {
    const replacement = await r.healthEvents.create(home, { ...values, recordedByMemberId: actor.operatorMemberId, confirmationStatus: pending ? 'pending_confirmation' : 'effective', currentRevisionNo: 1 });
    for (const memberId of newMembers) await r.healthEventMembers.create(home, { healthEventId: replacement.id, memberId, relationKind: newMembers.length === 1 ? 'subject' : 'participant' });
    for (const detail of (await all(r.healthEventMemberDetails, home)).filter((row) => row.healthEventId === event.id && newMembers.includes(row.memberId))) await r.healthEventMemberDetails.create(home, { healthEventId: replacement.id, memberId: detail.memberId, detailSchemaVersion: detail.detailSchemaVersion, detailJson: detail.detailJson, occurredStartAt: detail.occurredStartAt, occurredEndAt: detail.occurredEndAt, timePrecision: detail.timePrecision, confirmationStatus: replacement.confirmationStatus, currentRevisionNo: 1 });
    await reviseEvent(context, event, { supersededByEventId: replacement.id, confirmationStatus: 'withdrawn' }, p.payload.correctionReason);
    await r.healthEventRelations.create(home, { fromEventId: replacement.id, toEventId: event.id, relationKind: 'corrects', createdByMemberId: actor.operatorMemberId, sourceItemId: p.sourceRefs[0]!, confirmationStatus: replacement.confirmationStatus });
    await initialRevision(context, replacement);
    await eventSources(context, replacement.id, 'correction_basis');
    await audit(context, 'health_event', replacement.id);
    return eventReceipt(context, event.eventKind, replacement.id, 1, pending ? await createConfirmation(context, 'health_event', replacement.id, 1) : undefined);
  }
  const version = await reviseEvent(context, event, { eventDataJson: values.eventDataJson, normalizedText: values.normalizedText, keywords: values.keywords, occurredStartAt: values.occurredStartAt ?? null, occurredEndAt: values.occurredEndAt ?? null, timePrecision: values.timePrecision, timezone: values.timezone ?? actor.timezone, originalTimeExpression: values.originalTimeExpression ?? null, eventState: values.eventState, confirmationStatus: pending ? 'pending_confirmation' : 'effective' }, p.payload.correctionReason);
  await eventSources(context, event.id, 'correction_basis');
  await audit(context, 'health_event', event.id);
  return eventReceipt(context, event.eventKind, event.id, version, pending ? await createConfirmation(context, 'health_event', event.id, version) : undefined);
}
export function createHealthEventService(dependencies: ServiceDependencies) { return { execute: executeService(dependencies, ['health_event.record', 'health_event.composite_record', 'health_event.correct', 'health_event.retract'], handle) }; }
export type HealthEventService = ReturnType<typeof createHealthEventService>;
