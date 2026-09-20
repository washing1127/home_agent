import { afterAll, beforeAll, beforeEach, expect, expectTypeOf, test } from 'vitest';
import type { Transaction } from 'kysely';
import { appendMemberEvent, createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { createKysely } from '../../../../packages/infrastructure/src/database/client';
import type { DatabaseSchema } from '../../../../packages/infrastructure/src/database/schema';
import {
  closeTestDatabase,
  captureMemberEventWakeup,
  createFictionalHousehold,
  createTestDatabase,
  migrateTestDatabase,
  resetTestDatabase,
  type TestDatabaseContext,
} from '@home-health/test-support';

let context: TestDatabaseContext | undefined;
let database: Database | undefined;

beforeAll(async () => {
  context = await createTestDatabase();
  await migrateTestDatabase(context);
  database = createDatabase(process.env.TEST_DATABASE_URL!);
});
beforeEach(() => {
  if (!context) throw new Error('test database unavailable');
  return resetTestDatabase(context);
});
afterAll(async () => {
  if (database) await database.close();
  if (context) { await resetTestDatabase(context); await closeTestDatabase(context); }
});

test('member event ids are durable, monotonic, replayable and carry entity versions', async () => {
  const { household, operator } = await createFictionalHousehold(database!);
  const identity = { householdId: household.id, memberId: operator.id };
  const messageId = newDatabaseId();
  const first = await database!.memberEvents.append(identity, {
    eventType: 'message_saved',
    entityVersion: '1',
    payload: { messageId },
  });
  const second = await database!.memberEvents.append(identity, {
    eventType: 'agent_run_progress',
    entityVersion: '2',
    payload: { runId: newDatabaseId(), status: 'assembling_context' },
  });

  expect(BigInt(second.eventId)).toBeGreaterThan(BigInt(first.eventId));
  expect(await database!.memberEvents.watermark(identity)).toBe(second.eventId);
  const replay = database!.memberEvents.replay(identity, { afterEventId: first.eventId, limit: 20 });
  await expect(replay)
    .resolves.toMatchObject({ kind: 'events', watermark: second.eventId, events: [{ eventId: second.eventId, entityVersion: '2' }] });
  await expect(database!.memberEvents.replay(identity, { afterEventId: first.eventId, limit: 20 }))
    .resolves.toEqual(await replay);
});

test('concurrent appends serialize to distinct increasing member event ids', async () => {
  const firstMember = await createFictionalHousehold(database!);
  const secondMember = await createFictionalHousehold(database!);
  const identity = { householdId: firstMember.household.id, memberId: firstMember.operator.id };
  const otherIdentity = { householdId: secondMember.household.id, memberId: secondMember.operator.id };
  const events = await Promise.all(Array.from({ length: 8 }, (_, index) => database!.memberEvents.append(identity, {
    eventType: 'agent_run_progress' as const,
    entityVersion: String(index + 1),
    payload: { runId: newDatabaseId(), status: 'calling_model' },
  })));
  const otherEvents = await Promise.all(Array.from({ length: 3 }, (_, index) => database!.memberEvents.append(otherIdentity, {
    eventType: 'agent_run_progress' as const,
    entityVersion: String(index + 1),
    payload: { runId: newDatabaseId(), status: 'calling_model' },
  })));
  const ids = events.map(event => BigInt(event.eventId)).sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  expect(ids.map(String)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
  expect(otherEvents.map(event => event.eventId).sort()).toEqual(['1', '2', '3']);
  expect(await database!.memberEvents.watermark(identity)).toBe('8');
  await expect(database!.memberEvents.replay(identity, { limit: 20 })).resolves.toMatchObject({
    kind: 'events', watermark: '8', events: expect.arrayContaining(events.map(event => expect.objectContaining({ eventId: event.eventId }))),
  });
});

test('a cursor cannot be replayed under another member scope', async () => {
  const left = await createFictionalHousehold(database!);
  const right = await createFictionalHousehold(database!);
  const event = await database!.memberEvents.append({ householdId: left.household.id, memberId: left.operator.id }, {
    eventType: 'memory_changed', entityVersion: '3', payload: { memoryId: newDatabaseId(), status: 'active' },
  });

  const foreign = await database!.memberEvents.replay(
    { householdId: right.household.id, memberId: right.operator.id },
    { afterEventId: event.eventId, limit: 20 },
  );
  const unknown = await database!.memberEvents.replay(
    { householdId: right.household.id, memberId: right.operator.id },
    { afterEventId: '999999', limit: 20 },
  );
  expect(foreign).toEqual(unknown);
  expect(foreign).toMatchObject({ kind: 'resync_required', reason: 'cursor_invalid' });
});

test('unknown and expired cursors require resynchronization', async () => {
  const { household, operator } = await createFictionalHousehold(database!);
  const identity = { householdId: household.id, memberId: operator.id };
  const expired = await database!.memberEvents.append(identity, {
    eventType: 'message_saved', entityVersion: '1', payload: { messageId: newDatabaseId() },
    expiresAt: new Date('2026-01-01T00:00:00.000Z'),
  });

  await expect(database!.memberEvents.replay(identity, { afterEventId: expired.eventId, limit: 20, now: new Date('2026-09-20T00:00:00.000Z') }))
    .resolves.toMatchObject({ kind: 'resync_required', reason: 'cursor_expired' });
  await expect(database!.memberEvents.replay(identity, { afterEventId: '999999999999999999', limit: 20 }))
    .resolves.toMatchObject({ kind: 'resync_required', reason: 'cursor_invalid' });
});

test('public watermark and replay use the same expiry instant while the scan watermark retains expired rows', async () => {
  const { household, operator } = await createFictionalHousehold(database!);
  const identity = { householdId: household.id, memberId: operator.id };
  const now = new Date('2098-01-01T00:00:00.000Z');
  const live = await database!.memberEvents.append(identity, {
    eventType: 'message_saved', entityVersion: '1', payload: { messageId: newDatabaseId() },
    expiresAt: new Date(now.getTime() + 1),
  });
  const expired = await database!.memberEvents.append(identity, {
    eventType: 'message_saved', entityVersion: '2', payload: { messageId: newDatabaseId() }, expiresAt: now,
  });
  expect(await database!.memberEvents.watermark(identity, now)).toBe(live.eventId);
  expect(await database!.memberEvents.internalWatermark(identity)).toBe(expired.eventId);
  await expect(database!.memberEvents.replay(identity, { afterEventId: expired.eventId, limit: 20, now }))
    .resolves.toMatchObject({ kind: 'resync_required', reason: 'cursor_expired', watermark: live.eventId });
  await expect(database!.memberEvents.replay(identity, { afterEventId: live.eventId, limit: 20, now }))
    .resolves.toMatchObject({ kind: 'events', events: [], watermark: live.eventId, scanWatermark: expired.eventId, nextCursor: expired.eventId });
  await expect(database!.memberEvents.replay(identity, { limit: 20, now: new Date(now.getTime() + 1) }))
    .resolves.toMatchObject({ kind: 'events', events: [], watermark: '0', scanWatermark: expired.eventId, nextCursor: expired.eventId });
});

test('a global event committed between watermark reads remains reachable after the bounded scan', async () => {
  const { household, operator } = await createFictionalHousehold(database!);
  const identity = { householdId: household.id, memberId: operator.id };
  const base = database!.memberEvents;
  const live = await base.append(identity, {
    eventType: 'message_saved', entityVersion: '1', payload: { messageId: newDatabaseId() },
  });
  const expired = await base.append(identity, {
    eventType: 'message_saved', entityVersion: '2', payload: { messageId: newDatabaseId() }, expiresAt: new Date('2020-01-01'),
  });
  let committed!: () => void;
  const commit = new Promise<void>(resolve => { committed = resolve; });
  let concurrentId: string | undefined;
  const racingStore = {
    ...base,
    async internalWatermark(scope: Parameters<typeof base.internalWatermark>[0]) {
      const bound = await base.internalWatermark(scope);
      if (!concurrentId) {
        concurrentId = (await base.append(scope, {
          eventType: 'message_saved', entityVersion: '3', payload: { messageId: newDatabaseId() },
        })).eventId;
        committed();
      }
      return bound;
    },
    async watermark(scope: Parameters<typeof base.watermark>[0], now?: Date) {
      await commit;
      return base.watermark(scope, now);
    },
  };
  const first = await racingStore.replay(identity, { afterEventId: live.eventId, limit: 20 });
  expect(first).toMatchObject({ kind: 'events', events: [], watermark: concurrentId, scanWatermark: expired.eventId, nextCursor: expired.eventId });
  if (first.kind !== 'events') throw new Error('expected a bounded scan');
  await expect(racingStore.replay(identity, { afterScanEventId: first.nextCursor, limit: 20 }))
    .resolves.toMatchObject({ kind: 'events', events: [{ eventId: concurrentId }], nextCursor: concurrentId });
});

test('transaction append is transaction-only and rollback changes no event, watermark, or notification', async () => {
  expectTypeOf(appendMemberEvent).parameter(0).toEqualTypeOf<Transaction<DatabaseSchema>>();
  const { household, operator } = await createFictionalHousehold(database!);
  const identity = { householdId: household.id, memberId: operator.id };
  const db = createKysely(process.env.TEST_DATABASE_URL!);
  await expect(captureMemberEventWakeup(context!, async () => {
    await expect(db.transaction().execute(async tx => {
      await appendMemberEvent(tx, identity, { eventType: 'message_saved', entityVersion: '1', payload: { messageId: newDatabaseId() } });
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
  }, 250)).rejects.toThrow('notification timeout');
  expect(await database!.memberEvents.watermark(identity)).toBe('0');
  await expect(database!.memberEvents.replay(identity, { limit: 20 })).resolves.toMatchObject({ kind: 'events', events: [], watermark: '0' });
  await db.destroy();
});

test('database notification contains only a constant wake-up marker', async () => {
  const { household, operator } = await createFictionalHousehold(database!);
  const received = captureMemberEventWakeup(context!, async () => {
    await database!.memberEvents.append({ householdId: household.id, memberId: operator.id }, {
        eventType: 'message_saved', entityVersion: '1', payload: { messageId: newDatabaseId() },
    });
  });
  await expect(received).resolves.toBe('changed');
});
