export type ReminderScheduleRecord = Readonly<{ householdId: string; reminderId: string; version: number; recipientMemberId: string; timezone: string; scheduledAt: Date | null; recurrenceRule: unknown; status: 'active' | 'paused' | 'cancelled' | 'completed' }>;
export type ReminderOccurrence = Readonly<{ householdId: string; reminderId: string; reminderVersion: number; recipientMemberId: string; scheduledAt: Date; localScheduledAt: string; triggerKey: string }>;
export type DueReminderInstance = Readonly<{ householdId: string; instanceId: string; reminderId: string; reminderVersion: number; recipientMemberId: string; scheduledAt: Date; status: 'pending' }>;
export interface ReminderSchedulerStore {
  listActive(householdId?: string): Promise<readonly ReminderScheduleRecord[]>;
  insertInstances(rows: readonly ReminderOccurrence[]): Promise<number>;
  cancelPending(householdId: string, reminderId: string, beforeVersion?: number): Promise<number>;
  lockDue(householdId: string, instanceId: string, now: Date): Promise<DueReminderInstance | null>;
  markTriggered(row: DueReminderInstance, result: { triggeredAt: Date; delivery: 'notify' | 'silent' }): Promise<boolean | void>;
}

type Local = { year: number; month: number; day: number; hour: number; minute: number };
type Rule = { kind: 'daily' | 'weekly' | 'monthly' | 'interval'; startAt: { start: string }; endAt?: { end?: string; start?: string }; weekdays?: number[]; dayOfMonth?: number; intervalMinutes?: number; invalidLocalTime?: 'move_forward' };
const formatter = (timezone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function local(date: Date, timezone: string): Local { const values: Record<string, number> = {}; for (const part of formatter(timezone).formatToParts(date)) if (part.type !== 'literal') values[part.type] = Number(part.value); return { year: values.year!, month: values.month!, day: values.day!, hour: values.hour!, minute: values.minute! }; }
const stamp = (v: Local) => Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute);
const localText = (v: Local) => `${String(v.year).padStart(4,'0')}-${String(v.month).padStart(2,'0')}-${String(v.day).padStart(2,'0')}T${String(v.hour).padStart(2,'0')}:${String(v.minute).padStart(2,'0')}`;
function instantFor(target: Local, timezone: string): Date {
  const nominal = stamp(target); const offsets = new Set<number>();
  for (const hours of [-48, -24, 0, 24, 48]) { const sample = new Date(nominal + hours * 3_600_000); offsets.add(sample.getTime() - stamp(local(sample, timezone))); }
  const matches = [...offsets].map(offset => new Date(nominal + offset)).filter(candidate => stamp(local(candidate, timezone)) === nominal).sort((a,b)=>a.getTime()-b.getTime());
  if (matches.length) return matches[0]!; // fold: earlier instant
  for (let minute = 1; minute <= 180; minute++) { const shifted = new Date(nominal + minute * 60_000); const shiftedLocal: Local = { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth()+1, day: shifted.getUTCDate(), hour: shifted.getUTCHours(), minute: shifted.getUTCMinutes() }; const resolved = instantFor(shiftedLocal, timezone); if (resolved) return resolved; }
  throw new Error('INVALID_LOCAL_TIME');
}
function addDays(value: Local, days: number): Local { const d = new Date(Date.UTC(value.year, value.month - 1, value.day + days, value.hour, value.minute)); return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() }; }
const isoEnd = (rule: Rule) => rule.endAt?.end ?? rule.endAt?.start;

export function expandReminderOccurrences(reminder: ReminderScheduleRecord, from: Date, until: Date): ReminderOccurrence[] {
  if (reminder.status !== 'active') return [];
  const make = (scheduledAt: Date, localScheduledAt: string): ReminderOccurrence => ({ householdId: reminder.householdId, reminderId: reminder.reminderId, reminderVersion: reminder.version, recipientMemberId: reminder.recipientMemberId, scheduledAt, localScheduledAt, triggerKey: `${reminder.reminderId}:${reminder.version}:${scheduledAt.toISOString()}` });
  if (!reminder.recurrenceRule) return reminder.scheduledAt && reminder.scheduledAt >= from && reminder.scheduledAt < until ? [make(reminder.scheduledAt, localText(local(reminder.scheduledAt, reminder.timezone)))] : [];
  const rule = reminder.recurrenceRule as Rule; const start = new Date(rule.startAt.start); if (!Number.isFinite(start.getTime())) throw new Error('INVALID_RECURRENCE');
  const end = isoEnd(rule) ? new Date(isoEnd(rule)!) : undefined;
  if (rule.kind === 'interval') { if (!Number.isInteger(rule.intervalMinutes) || rule.intervalMinutes! < 1) throw new Error('INVALID_RECURRENCE'); const result: ReminderOccurrence[] = []; const step = rule.intervalMinutes! * 60_000; let time = start.getTime() + Math.max(0, Math.ceil((from.getTime() - start.getTime()) / step)) * step; for (; time < until.getTime() && (!end || time <= end.getTime()); time += step) { const at = new Date(time); result.push(make(at, localText(local(at, reminder.timezone)))); } return result; }
  const startLocal = local(start, reminder.timezone); const result: ReminderOccurrence[] = [];
  for (let offset = 0; offset <= 3700; offset++) { const candidateLocal = addDays(startLocal, offset); const approximate = Date.UTC(candidateLocal.year, candidateLocal.month - 1, candidateLocal.day); if (approximate > until.getTime() + 2 * 86_400_000) break; const weekday = new Date(Date.UTC(candidateLocal.year, candidateLocal.month - 1, candidateLocal.day)).getUTCDay() || 7; const selected = rule.kind === 'daily' || (rule.kind === 'weekly' && rule.weekdays?.includes(weekday)) || (rule.kind === 'monthly' && candidateLocal.day === rule.dayOfMonth); if (!selected) continue; const at = instantFor(candidateLocal, reminder.timezone); if (at < start || at < from || at >= until || (end && at > end)) continue; result.push(make(at, localText(candidateLocal))); }
  return result;
}

export function createReminderScheduler(store: ReminderSchedulerStore, options: { windowDays?: number; silentAfterMs?: number;notificationsEnabled?:boolean } = {}) {
  const windowDays = options.windowDays ?? 30, silentAfterMs = options.silentAfterMs ?? 2 * 60 * 60 * 1000,notificationsEnabled=options.notificationsEnabled??false;
  return {
    async materialize(input: { now: Date; householdId?: string }) { const reminders = await store.listActive(input.householdId); const until = new Date(input.now.getTime() + windowDays * 86_400_000); let inserted = 0; for (const reminder of reminders) inserted += await store.insertInstances(expandReminderOccurrences(reminder, input.now, until)); return { considered: reminders.length, inserted }; },
    async replaceFuture(householdId: string, reminderId: string, currentVersion: number, now: Date) { const reminder = (await store.listActive(householdId)).find(row => row.reminderId === reminderId && row.version === currentVersion); const cancelled = await store.cancelPending(householdId, reminderId, reminder ? currentVersion : undefined); const inserted = reminder ? await store.insertInstances(expandReminderOccurrences(reminder, now, new Date(now.getTime() + windowDays * 86_400_000))) : 0; return { cancelled, inserted }; },
    async fire(householdId: string, instanceId: string, now: Date) { const row = await store.lockDue(householdId, instanceId, now); if (!row) return { status: 'ignored' as const }; const delivery = notificationsEnabled&&now.getTime() - row.scheduledAt.getTime() <= silentAfterMs ? 'notify' as const : 'silent' as const; if (await store.markTriggered(row, { triggeredAt: now, delivery }) === false) return { status: 'ignored' as const }; return { status: 'triggered' as const, delivery }; },
  };
}
export type ReminderScheduler = ReturnType<typeof createReminderScheduler>;
