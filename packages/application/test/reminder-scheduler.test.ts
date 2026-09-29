import { describe, expect, it } from 'vitest';
import { createReminderScheduler, expandReminderOccurrences, type ReminderScheduleRecord, type ReminderSchedulerStore } from '../src/reminders/scheduler';

const recurring = (rule: unknown, timezone = 'America/New_York'): ReminderScheduleRecord => ({ householdId: 'h', reminderId: 'r', version: 2, recipientMemberId: 'm', timezone, scheduledAt: null, recurrenceRule: rule, status: 'active' });

describe('reminder occurrence expansion', () => {
  it('materializes only the rolling 30-day window and is deterministic across duplicate scans', async () => {
    const reminder = recurring({ kind: 'daily', startAt: { start: '2026-01-01T13:00:00.000Z' } }, 'Asia/Shanghai');
    const occurrences = expandReminderOccurrences(reminder, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-31T00:00:00Z'));
    expect(occurrences).toHaveLength(30);
    const keys = new Set<string>();
    const store: ReminderSchedulerStore = { listActive: async () => [reminder], insertInstances: async rows => { let inserted = 0; for (const row of rows) if (!keys.has(row.triggerKey)) { keys.add(row.triggerKey); inserted++; } return inserted; }, cancelPending: async () => 0, lockDue: async () => null, markTriggered: async () => undefined };
    const scheduler = createReminderScheduler(store);
    expect(await scheduler.materialize({ now: new Date('2026-01-01T00:00:00Z') })).toEqual({ considered: 1, inserted: 30 });
    expect(await scheduler.materialize({ now: new Date('2026-01-01T00:00:00Z') })).toEqual({ considered: 1, inserted: 0 });
  });

  it('moves a DST gap forward and chooses the earlier instant in a fold', () => {
    const gap = recurring({ kind: 'daily', startAt: { start: '2026-03-07T07:30:00.000Z' }, invalidLocalTime: 'move_forward' });
    expect(expandReminderOccurrences(gap, new Date('2026-03-08T00:00:00Z'), new Date('2026-03-09T00:00:00Z'))[0]?.scheduledAt.toISOString()).toBe('2026-03-08T07:00:00.000Z');
    const fold = recurring({ kind: 'daily', startAt: { start: '2026-10-31T05:30:00.000Z' }, invalidLocalTime: 'move_forward' });
    expect(expandReminderOccurrences(fold, new Date('2026-11-01T00:00:00Z'), new Date('2026-11-02T12:00:00Z'))[0]?.scheduledAt.toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('supports weekly, monthly and interval rules', () => {
    const start = { start: '2026-01-01T08:00:00.000Z' };
    expect(expandReminderOccurrences(recurring({ kind: 'weekly', weekdays: [4], startAt: start }, 'UTC'), new Date('2026-01-01'), new Date('2026-01-16'))).toHaveLength(3);
    expect(expandReminderOccurrences(recurring({ kind: 'monthly', dayOfMonth: 31, startAt: start }, 'UTC'), new Date('2026-01-01'), new Date('2026-03-01'))).toHaveLength(1);
    expect(expandReminderOccurrences(recurring({ kind: 'interval', intervalMinutes: 60, startAt: start }, 'UTC'), new Date('2026-01-01T08:00Z'), new Date('2026-01-01T11:00Z'))).toHaveLength(3);
  });

  it('marks a due instance silent after two hours', async () => {
    let result: unknown;
    const store: ReminderSchedulerStore = { listActive: async () => [], insertInstances: async () => 0, cancelPending: async () => 0, lockDue: async () => ({ householdId: 'h', instanceId: 'i', reminderId: 'r', reminderVersion: 1, recipientMemberId: 'm', scheduledAt: new Date('2026-01-01T08:00Z'), status: 'pending' }), markTriggered: async (_row, value) => { result = value; } };
    expect(await createReminderScheduler(store).fire('h', 'i', new Date('2026-01-01T10:00:01Z'))).toEqual({ status: 'triggered', delivery: 'silent' });
    expect(result).toMatchObject({ delivery: 'silent' });
  });

  it('marks an on-time reminder silent when v1 notifications are disabled', async () => {
    let result: unknown;
    const store: ReminderSchedulerStore = { listActive: async () => [], insertInstances: async () => 0, cancelPending: async () => 0, lockDue: async () => ({ householdId: 'h', instanceId: 'i', reminderId: 'r', reminderVersion: 1, recipientMemberId: 'm', scheduledAt: new Date('2026-01-01T10:00Z'), status: 'pending' }), markTriggered: async (_row, value) => { result = value; } };
    expect(await createReminderScheduler(store).fire('h','i',new Date('2026-01-01T10:00:01Z'))).toEqual({status:'triggered',delivery:'silent'});
    expect(result).toMatchObject({delivery:'silent'});
  });
});
