import type { ActionProposal } from '../../../contracts/src/actions';
import { assertExpectedVersion, assertTemporalRange, reject, reminderTransition } from '../../../domain/src';
import { all, audit, createConfirmation, executeService, invalidateSummaries, members, receipt, type CommandContext, type ServiceDependencies } from '../ports/context';
import type { RemindersRecord } from '../ports/records';
type ReminderPayload = Extract<ActionProposal, { action: 'reminder.propose' }>['payload'];
export function scheduleValues(schedule: ReminderPayload['schedule'], timezone: string) {
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { reject('INVALID_TIMEZONE'); }
  const time = schedule.kind === 'once' ? schedule.at : schedule.rule.startAt;
  assertTemporalRange(time);
  if (schedule.kind === 'recurring' && schedule.rule.endAt) assertTemporalRange(schedule.rule.endAt);
  if (!time.start || time.precision !== 'instant') reject('PRECISE_REMINDER_TIME_REQUIRED');
  if (time.timezone && time.timezone !== timezone) reject('REMINDER_TIMEZONE_CONFLICT');
  if (schedule.kind === 'recurring' && schedule.rule.endAt && (!schedule.rule.endAt.start || Date.parse(schedule.rule.endAt.start) <= Date.parse(time.start))) reject('INVALID_RECURRENCE_END');
  return { scheduledAt: schedule.kind === 'once' ? new Date(time.start) : null, recurrenceSchemaVersion: schedule.kind === 'once' ? null : 1, recurrenceRuleJson: schedule.kind === 'once' ? null : schedule.rule, nextTriggerAt: new Date(time.start) };
}
export async function reminderSources(context: CommandContext, reminderId: string, role: 'original_statement' | 'user_confirmation' | 'correction_basis'): Promise<void> {
  const r = context.repositories; const home = context.actor.householdId;
  const previous = await all(r.reminderSources, home);
  for (const sourceItemId of context.command.proposal.sourceRefs) if (!previous.some((row) => row.reminderId === reminderId && row.sourceItemId === sourceItemId && row.usageRole === role)) await r.reminderSources.create(home, { reminderId, sourceItemId, usageRole: role });
}
export async function appendReminderVersion(context: CommandContext, current: RemindersRecord, changes: Partial<Pick<RemindersRecord, 'content' | 'timezone' | 'scheduledAt' | 'recurrenceSchemaVersion' | 'recurrenceRuleJson' | 'nextTriggerAt' | 'status'>>, reason: string) {
  const r = context.repositories; const home = context.actor.householdId;
  const prior = await r.reminderVersions.findByIdIncludingHistory(home, current.currentVersionId);
  if (!prior) return reject('REMINDER_VERSION_NOT_FOUND');
  const next = { ...current, ...changes };
  const version = await r.reminderVersions.create(home, { reminderId: current.id, versionNo: prior.versionNo + 1, schemaVersion: 1, content: next.content, timezone: next.timezone, scheduledAt: next.scheduledAt, recurrenceRuleJson: next.recurrenceRuleJson, recordedByMemberId: context.actor.operatorMemberId, changeReason: reason });
  await r.reminders.update(home, current.id, { ...changes, currentVersionId: version.id });
  for (const instance of await all(r.reminderInstances, home)) if (instance.reminderId === current.id && instance.status === 'pending') await r.reminderInstances.update(home, instance.id, { status: 'cancelled' });
  await invalidateSummaries(context, { reminderVersionId: current.currentVersionId });
  return version;
}
async function handle(context: CommandContext) {
  const { repositories: r, actor, command: { proposal: p } } = context; const home = actor.householdId;
  if (p.action === 'reminder.propose') {
    if (p.payload.recipientMemberRef !== actor.operatorMemberId) reject('REMINDER_RECIPIENT_FORBIDDEN', 'permission');
    if (p.payload.applicableMemberRefs) await members(context, p.payload.applicableMemberRefs);
    const values = scheduleValues(p.payload.schedule, p.payload.timezone);
    const reminderId = context.dependencies.newId(); const versionId = context.dependencies.newId();
    await r.reminders.create(home, { createdByMemberId: actor.operatorMemberId, recipientMemberId: actor.operatorMemberId, content: p.payload.content, timezone: p.payload.timezone, ...values, nextTriggerAt: null, status: 'pending_confirmation', currentVersionId: versionId }, reminderId);
    await r.reminderVersions.create(home, { reminderId, versionNo: 1, schemaVersion: 1, content: p.payload.content, timezone: p.payload.timezone, scheduledAt: values.scheduledAt, recurrenceRuleJson: values.recurrenceRuleJson, recordedByMemberId: actor.operatorMemberId }, versionId);
    await reminderSources(context, reminderId, 'original_statement');
    const confirmationId = await createConfirmation(context, 'reminder', reminderId, 1);
    await audit(context, 'reminder', reminderId);
    const result = receipt(context, reminderId, 1, confirmationId);
    if (p.payload.applicableMemberRefs) result.result!.summary += `适用于${p.payload.applicableMemberRefs.length}名成员，成员范围见确认请求。`;
    return result;
  }
  if (p.action !== 'reminder.modify' && p.action !== 'reminder.pause' && p.action !== 'reminder.resume' && p.action !== 'reminder.cancel') return reject('UNSUPPORTED_ACTION');
  const reminder = await r.reminders.lockByIdIncludingHistory(home, p.payload.target.targetRef);
  if (!reminder || reminder.recipientMemberId !== actor.operatorMemberId || reminder.createdByMemberId !== actor.operatorMemberId) reject('REMINDER_FORBIDDEN', 'permission');
  const current = await r.reminderVersions.findByIdIncludingHistory(home, reminder.currentVersionId);
  if (!current) return reject('REMINDER_VERSION_NOT_FOUND');
  assertExpectedVersion(p.payload.target.expectedVersion, current.versionNo);
  const status = reminderTransition(reminder.status, p.action);
  let changes: Parameters<typeof appendReminderVersion>[2] = { status, nextTriggerAt: null };
  if (p.action === 'reminder.modify') {
    const intent = context.authorization.explicitUserIntent;
    if (!intent || intent.kind !== 'reminder.modify' || intent.operatorMemberId !== actor.operatorMemberId || intent.sourceMessageId !== context.command.sourceMessageId || intent.targetRef !== reminder.id) reject('EXPLICIT_MODIFICATION_REQUIRED', 'permission');
    if (p.payload.content === undefined && p.payload.schedule === undefined) reject('EMPTY_REMINDER_MODIFICATION');
    changes = { status, ...(p.payload.content !== undefined ? { content: p.payload.content } : {}), ...(p.payload.schedule ? scheduleValues(p.payload.schedule, reminder.timezone) : {}) };
    if (status === 'paused') changes.nextTriggerAt = null;
  }
  if (p.action === 'reminder.resume') {
    const start = reminder.scheduledAt ?? (reminder.recurrenceRuleJson && typeof reminder.recurrenceRuleJson === 'object' && !Array.isArray(reminder.recurrenceRuleJson) ? reminder.recurrenceRuleJson.startAt : null);
    if (start instanceof Date) changes.nextTriggerAt = start;
    else if (start && typeof start === 'object' && !Array.isArray(start) && typeof start.start === 'string') changes.nextTriggerAt = new Date(start.start);
  }
  const version = await appendReminderVersion(context, reminder, changes, p.payload.reason ?? p.action);
  await reminderSources(context, reminder.id, 'correction_basis');
  await audit(context, 'reminder', reminder.id);
  return receipt(context, reminder.id, version.versionNo);
}
export function createReminderService(dependencies: ServiceDependencies) { return { execute: executeService(dependencies, ['reminder.propose', 'reminder.modify', 'reminder.pause', 'reminder.resume', 'reminder.cancel'], handle) }; }
export type ReminderService = ReturnType<typeof createReminderService>;
