import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
let context: TestDatabaseContext;
let database: Database;
beforeAll(async () => {
  context = await createTestDatabase();
  await migrateTestDatabase(context);
  database = createDatabase(process.env.TEST_DATABASE_URL!);
});
afterEach(async () => resetTestDatabase(context));
afterAll(async () => { await database?.close(); if (context) await closeTestDatabase(context); });

test.each(['effective', 'pending_confirmation'] as const)('memory membership includes primary and associated members without duplicates: %s', async (confirmationStatus) => {
  const { household, operator, subject } = await createFictionalHousehold(database);
  const ids: string[] = [];
  for (const mode of ['primary_only', 'multiple_members', 'both'] as const) {
    const id = newDatabaseId(); const versionId = newDatabaseId(); ids.push(id);
    await database.unitOfWork(async (repositories) => {
      await repositories.memories.create(household.id, { primaryMemberId: mode === 'multiple_members' ? operator.id : subject.id, memoryType: 'general_health', currentVersionId: versionId, status: confirmationStatus === 'effective' ? 'active' : 'pending' }, id);
      await repositories.memoryVersions.create(household.id, { memoryId: id, versionNo: 1, schemaVersion: 1, contentJson: { fictional: true }, normalizedText: '虚构测试记忆', recordedByMemberId: operator.id, statementKind: 'family_report', confirmationStatus }, versionId);
      if (mode !== 'primary_only') {
        await repositories.memoryMembers.create(household.id, { memoryId: id, memberId: subject.id });
        await repositories.memoryMembers.create(household.id, { memoryId: id, memberId: operator.id });
      }
    });
  }
  const query = confirmationStatus === 'effective' ? database.repositories.memories.listEffectiveForMember : database.repositories.memories.listPendingForMember;
  const results = await query(household.id, subject.id);
  expect(results.items.map((item) => item.memory.id).sort()).toEqual(ids.sort());
  expect((await query(household.id, operator.id)).items).toHaveLength(2);
  const unrelated = await database.repositories.members.create(household.id, { displayName: 'Fictional unrelated', preferredName: 'Unrelated', memberKind: 'managed', role: 'member', status: 'active' });
  expect((await query(household.id, unrelated.id)).items).toHaveLength(0);
  const otherHousehold = await database.households.create({ name: 'Fictional other household', status: 'active' });
  expect((await query(otherHousehold.id, subject.id)).items).toHaveLength(0);
});

test('effective event query includes ongoing and occurred, excluding other states and superseded facts', async () => {
  const { household, operator, subject } = await createFictionalHousehold(database);
  const expectedIds: string[] = [];
  for (const eventState of ['occurred', 'ongoing', 'planned', 'cancelled'] as const) {
    const event = await database.repositories.healthEvents.create(household.id, { eventKind: 'symptom', eventSchemaVersion: 1, eventDataJson: {}, recordedByMemberId: operator.id, timePrecision: 'unknown', eventState, confirmationStatus: 'effective', statementKind: 'family_report', currentRevisionNo: 1 });
    await database.repositories.healthEventMembers.create(household.id, { healthEventId: event.id, memberId: subject.id, relationKind: 'subject' });
    if (eventState === 'occurred' || eventState === 'ongoing') expectedIds.push(event.id);
  }
  for (const confirmationStatus of ['candidate', 'pending_confirmation', 'rejected', 'withdrawn', 'effective'] as const) {
    const event = await database.repositories.healthEvents.create(household.id, { eventKind: 'symptom', eventSchemaVersion: 1, eventDataJson: {}, recordedByMemberId: operator.id, timePrecision: 'unknown', eventState: 'ongoing', confirmationStatus, statementKind: 'family_report', currentRevisionNo: 1, ...(confirmationStatus === 'effective' ? { supersededByEventId: expectedIds[0]! } : {}) });
    await database.repositories.healthEventMembers.create(household.id, { healthEventId: event.id, memberId: subject.id, relationKind: 'subject' });
  }
  const results = await database.repositories.healthEvents.listEffectiveForMember(household.id, subject.id);
  expect(results.items.map((item) => item.id).sort()).toEqual(expectedIds.sort());
});

async function createRun() {
  const { household, operator } = await createFictionalHousehold(database);
  const conversation = await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const message = await database.repositories.messages.create(household.id, { conversationId: conversation.id, sequenceNo: '1', role: 'user', operatorMemberId: operator.id, contentType: 'text' });
  const run = await database.repositories.agentRuns.create(household.id, { conversationId: conversation.id, triggerMessageId: message.id, processingVersion: '0', status: 'queued' });
  return { household, run };
}

test.each(['from_status', 'to_status'] as const)('database rejects unknown transition %s', async (column) => {
  const { household, run } = await createRun();
  await expect(context.query(
    `INSERT INTO agent_run_transitions (id, household_id, run_id, from_status, to_status, reason_code) VALUES ($1, $2, $3, $4, $5, 'fixture')`,
    [newDatabaseId(), household.id, run.id, column === 'from_status' ? 'banana' : null, column === 'to_status' ? 'banana' : 'queued'],
  )).rejects.toMatchObject({ code: '23514' });
});

test('transition persistence boundary validates the same states as agent runs', async () => {
  const { household, run } = await createRun();
  for (const field of ['fromStatus', 'toStatus'] as const) {
    await expect(database.repositories.agentRunTransitions.create(household.id, { runId: run.id, fromStatus: null, toStatus: 'queued', reasonCode: 'fixture', [field]: 'banana' } as never)).rejects.toThrow('Invalid persistence enum');
  }
  const states = ['queued', 'preparing_inputs', 'assembling_context', 'calling_model', 'executing_tools', 'validating_actions', 'executing_actions', 'composing_response', 'completed', 'completed_needs_confirmation', 'superseded', 'cancelled', 'failed_retryable', 'failed_terminal'] as const;
  for (const state of states) {
    const transition = await database.repositories.agentRunTransitions.create(household.id, { runId: run.id, fromStatus: state, toStatus: state, reasonCode: 'fixture' });
    expect(transition.toStatus).toBe(state);
  }
  expect(await database.repositories.agentRunTransitions.create(household.id, { runId: run.id, fromStatus: null, toStatus: 'queued', reasonCode: 'fixture' })).toMatchObject({ fromStatus: null });
});

async function createPushContext() {
  const { household, operator } = await createFictionalHousehold(database);
  const first = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: 'Fictional first device', status: 'active' });
  const second = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: 'Fictional second device', status: 'active' });
  const session = await database.repositories.deviceSessions.create(household.id, { deviceId: first.id, memberId: operator.id, credentialHash: 'fictional-hash', expiresAt: new Date('2099-01-01') });
  return { household, operator, first, second, session };
}

test('push subscription rejects a session from another device in the same household', async () => {
  const { household, first, second, session } = await createPushContext();
  const input = { deviceSessionId: session.id, deviceId: second.id, endpoint: 'https://example.invalid/push', p256dh: 'fictional-p256dh', authSecret: 'fictional-auth', status: 'active' as const };
  await expect(database.repositories.pushSubscriptions.create(household.id, input)).rejects.toMatchObject({ code: '23503' });
  expect(await database.repositories.pushSubscriptions.create(household.id, { ...input, deviceId: first.id })).toMatchObject({ deviceId: first.id });
});

test('push attempt rejects a subscription from another device in the same household', async () => {
  const { household, operator, first, second, session } = await createPushContext();
  const subscription = await database.repositories.pushSubscriptions.create(household.id, { deviceSessionId: session.id, deviceId: first.id, endpoint: 'https://example.invalid/push', p256dh: 'fictional-p256dh', authSecret: 'fictional-auth', status: 'active' });
  const reminderId = newDatabaseId(); const versionId = newDatabaseId();
  const scheduledAt = new Date('2099-01-01');
  await database.unitOfWork(async (repositories) => {
    await repositories.reminders.create(household.id, { createdByMemberId: operator.id, recipientMemberId: operator.id, content: 'Fictional reminder', timezone: 'Asia/Shanghai', scheduledAt, status: 'active', currentVersionId: versionId }, reminderId);
    await repositories.reminderVersions.create(household.id, { reminderId, versionNo: 1, schemaVersion: 1, content: 'Fictional reminder', timezone: 'Asia/Shanghai', scheduledAt, recordedByMemberId: operator.id }, versionId);
  });
  const instance = await database.repositories.reminderInstances.create(household.id, { reminderId, reminderVersion: 1, scheduledAt, status: 'pending', triggerKey: 'fictional-trigger' });
  const input = { reminderInstanceId: instance.id, deviceId: second.id, pushSubscriptionId: subscription.id, attemptNo: 1, status: 'prepared' as const };
  await expect(database.repositories.pushAttempts.create(household.id, input)).rejects.toMatchObject({ code: '23503' });
  expect(await database.repositories.pushAttempts.create(household.id, { ...input, deviceId: first.id })).toMatchObject({ deviceId: first.id });
});
