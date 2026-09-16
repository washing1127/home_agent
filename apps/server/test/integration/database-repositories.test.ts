import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { closeTestDatabase, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { createDatabase, type Database } from '@home-health/infrastructure';
let context: TestDatabaseContext;
let database: Database;
beforeAll(async () => {
  context = await createTestDatabase();
  await migrateTestDatabase(context);
  database = createDatabase(process.env.TEST_DATABASE_URL!);
});
beforeEach(async () => resetTestDatabase(context));
afterEach(async () => resetTestDatabase(context));
afterAll(async () => { await database?.close(); if (context) await closeTestDatabase(context); });

test('repositories allocate UUIDv7, validate inputs and isolate families', async () => {
  const first = await database.households.create({ name: 'Fictional A', defaultTimezone: 'Asia/Shanghai', status: 'active' });
  const second = await database.households.create({ name: 'Fictional B', defaultTimezone: 'Asia/Shanghai', status: 'active' });
  const member = await database.repositories.members.create(first.id, {
    displayName: 'Fictional member', preferredName: 'Member', memberKind: 'managed', role: 'member', status: 'active',
  });
  expect(member.id).toMatch(/^[0-9a-f-]{14}7/);
  expect(member.createdAt).toBeInstanceOf(Date);
  expect(await database.repositories.members.findByIdIncludingHistory(second.id, member.id)).toBeUndefined();
  expect((await database.repositories.members.listIncludingHistory(first.id)).items).toHaveLength(1);
  expect((await database.repositories.members.listIncludingHistory(second.id)).items).toHaveLength(0);
  await expect(database.repositories.members.create(first.id, { displayName: 1 } as never)).rejects.toThrow();
  expect('query' in database).toBe(false);
});

test('unit of work rolls back all writes and committed writes persist', async () => {
  const home = await database.households.create({ name: 'Fictional', defaultTimezone: 'Asia/Shanghai', status: 'active' });
  await expect(database.unitOfWork(async (repositories) => {
    await repositories.members.create(home.id, { displayName: 'Rollback', preferredName: 'Rollback', memberKind: 'managed', role: 'member', status: 'active' });
    throw new Error('Injected failure');
  })).rejects.toThrow('Injected failure');
  expect((await database.repositories.members.listIncludingHistory(home.id)).items).toHaveLength(0);
  await database.unitOfWork(async (repositories) => {
    await repositories.members.create(home.id, { displayName: 'Persist', preferredName: 'Persist', memberKind: 'managed', role: 'member', status: 'active' });
  });
  expect((await database.repositories.members.listIncludingHistory(home.id)).items).toHaveLength(1);
});

test('current memory queries exclude candidates and withdrawn records while preserving versions', async () => {
  const home = await database.households.create({ name: 'Fictional versions', defaultTimezone: 'Asia/Shanghai', status: 'active' });
  const member = await database.repositories.members.create(home.id, { displayName: 'Reader', preferredName: 'Reader', memberKind: 'managed', role: 'member', status: 'active' });
  const { newDatabaseId } = await import('@home-health/infrastructure');
  const memoryId = newDatabaseId();
  const versionId = newDatabaseId();
  await database.unitOfWork(async (repositories) => {
    await repositories.memories.create(home.id, { memoryType: 'general_health', currentVersionId: versionId, status: 'active' }, memoryId);
    await repositories.memoryVersions.create(home.id, { memoryId, versionNo: 1, schemaVersion: 1, contentJson: { note: 'Fictional health record' }, normalizedText: '测试记忆', recordedByMemberId: member.id, statementKind: 'self_report', confirmationStatus: 'effective' }, versionId);
    await repositories.memoryMembers.create(home.id, { memoryId, memberId: member.id });
  });
  const candidateId = newDatabaseId();
  const candidateVersionId = newDatabaseId();
  await database.unitOfWork(async (repositories) => {
    await repositories.memories.create(home.id, { memoryType: 'general_health', currentVersionId: candidateVersionId, status: 'pending' }, candidateId);
    await repositories.memoryVersions.create(home.id, { memoryId: candidateId, versionNo: 1, schemaVersion: 1, contentJson: { note: 'Unconfirmed' }, normalizedText: '待确认', recordedByMemberId: member.id, statementKind: 'self_report', confirmationStatus: 'pending_confirmation' }, candidateVersionId);
    await repositories.memoryMembers.create(home.id, { memoryId: candidateId, memberId: member.id });
  });
  expect((await database.repositories.memories.listEffectiveForMember(home.id, member.id)).items).toHaveLength(1);
  expect((await database.repositories.memories.listPendingForMember(home.id, member.id)).items).toHaveLength(1);
  await expect(context.query('UPDATE memory_versions SET normalized_text = $1 WHERE id = $2', ['tampered', versionId])).rejects.toMatchObject({ code: '23514' });
  await database.repositories.memories.update(home.id, memoryId, { status: 'withdrawn' });
  expect((await database.repositories.memories.listEffectiveForMember(home.id, member.id)).items).toHaveLength(0);
  expect(await database.repositories.memoryVersions.findByIdIncludingHistory(home.id, versionId)).toMatchObject({ normalizedText: '测试记忆' });
});

test('member and recorder event queries express different relationships', async () => {
  const { createFictionalHousehold } = await import('@home-health/test-support');
  const { household, operator, subject } = await createFictionalHousehold(database);
  const event = await database.repositories.healthEvents.create(household.id, { eventKind: 'symptom', eventSchemaVersion: 1, eventDataJson: { note: 'Fictional symptom' }, recordedByMemberId: operator.id, timePrecision: 'unknown', eventState: 'occurred', confirmationStatus: 'effective', statementKind: 'family_report', currentRevisionNo: 1 });
  await database.repositories.healthEventMembers.create(household.id, { healthEventId: event.id, memberId: subject.id, relationKind: 'subject' });
  expect((await database.repositories.healthEvents.listEffectiveForMember(household.id, subject.id)).items).toHaveLength(1);
  expect((await database.repositories.healthEvents.listEffectiveForMember(household.id, operator.id)).items).toHaveLength(0);
  expect((await database.repositories.healthEvents.listRecordedByMemberIncludingHistory(household.id, operator.id)).items).toHaveLength(1);
});

test('message and attachment retry keys remain unique, originals survive rejected mutations', async () => {
  const { createFictionalHousehold } = await import('@home-health/test-support');
  const { household, operator } = await createFictionalHousehold(database);
  const repositories = database.repositories;
  const device = await repositories.devices.create(household.id, { memberId: operator.id, displayName: 'Fictional device', status: 'active' });
  const session = await repositories.deviceSessions.create(household.id, { memberId: operator.id, deviceId: device.id, credentialHash: 'fictional-hash', expiresAt: new Date('2099-01-01') });
  const conversation = await repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const message = await repositories.messages.create(household.id, { conversationId: conversation.id, sequenceNo: '1', role: 'user', operatorMemberId: operator.id, contentType: 'text', originalText: 'Fictional original', submittedViaSessionId: session.id, clientMessageKey: 'retry-message' });
  await expect(repositories.messages.create(household.id, { conversationId: conversation.id, sequenceNo: '2', role: 'user', operatorMemberId: operator.id, contentType: 'text', submittedViaSessionId: session.id, clientMessageKey: 'retry-message' })).rejects.toMatchObject({ code: '23505' });
  await expect(repositories.messages.update(household.id, message.id, { originalText: 'Tampered' })).rejects.toThrow('Immutable');
  const blob = await repositories.attachmentBlobs.create(household.id, { contentHash: 'fictional-sha256', byteSize: '123', detectedMediaType: 'image/png', storageBackend: 'local', storageKey: 'fictional-file', storageStatus: 'available' });
  const input = { blobId: blob.id, messageId: message.id, uploadedByMemberId: operator.id, submittedViaSessionId: session.id, clientAttachmentKey: 'retry-attachment', originalFilename: 'fictional.png', uploadStatus: 'uploaded' as const };
  const attachment = await repositories.attachments.create(household.id, input);
  await expect(repositories.attachments.create(household.id, input)).rejects.toMatchObject({ code: '23505' });
  expect(await repositories.attachments.findByIdIncludingHistory(household.id, attachment.id)).toMatchObject({ blobId: blob.id });
  expect(await repositories.messages.findByIdIncludingHistory(household.id, message.id)).toMatchObject({ originalText: 'Fictional original' });
  const source = await repositories.sourceItems.create(household.id, { sourceKind: 'attachment', attachmentId: attachment.id });
  expect(source.attachmentId).toBe(attachment.id);
  await expect(repositories.sourceItems.create(household.id, { sourceKind: 'message', attachmentId: attachment.id })).rejects.toMatchObject({ code: '23514' });
  await expect(repositories.sourceItems.create(household.id, { sourceKind: 'message', attachmentId: attachment.id, messageId: message.id })).rejects.toMatchObject({ code: '23514' });
});

test('reminder version ownership, instance retries, and cross-member device references are constrained', async () => {
  const { createFictionalHousehold } = await import('@home-health/test-support');
  const { newDatabaseId } = await import('@home-health/infrastructure');
  const { household, operator, subject } = await createFictionalHousehold(database);
  const id = newDatabaseId();
  const versionId = newDatabaseId();
  const scheduledAt = new Date('2099-01-01T00:00:00Z');
  await database.unitOfWork(async (repositories) => {
    await repositories.reminders.create(household.id, { createdByMemberId: operator.id, recipientMemberId: operator.id, content: 'Fictional reminder', timezone: 'Asia/Shanghai', scheduledAt, status: 'active', currentVersionId: versionId }, id);
    await repositories.reminderVersions.create(household.id, { reminderId: id, versionNo: 1, schemaVersion: 1, content: 'Fictional reminder', timezone: 'Asia/Shanghai', scheduledAt, recordedByMemberId: operator.id }, versionId);
  });
  const input = { reminderId: id, reminderVersion: 1, scheduledAt, status: 'pending' as const, triggerKey: 'fictional-trigger' };
  await database.repositories.reminderInstances.create(household.id, input);
  await expect(database.repositories.reminderInstances.create(household.id, { ...input, triggerKey: 'another-key' })).rejects.toMatchObject({ code: '23505' });
  await expect(database.repositories.reminderInstances.create(household.id, { ...input, reminderVersion: 2, triggerKey: 'missing-version' })).rejects.toMatchObject({ code: '23503' });
  const device = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: 'Fictional', status: 'active' });
  await expect(database.repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: subject.id, credentialHash: 'mismatched', expiresAt: scheduledAt })).rejects.toMatchObject({ code: '23503' });
});

test('keyset pages are bounded, ordered and do not duplicate records', async () => {
  const household = await database.households.create({ name: 'Pagination fixture', status: 'active' });
  for (let i = 0; i < 3; i++) await database.repositories.members.create(household.id, { displayName: `Fictional ${i}`, preferredName: 'Fixture', memberKind: 'managed', role: 'member', status: 'active' });
  const first = await database.repositories.members.listIncludingHistory(household.id, { limit: 2 });
  expect(first.items).toHaveLength(2);
  const second = await database.repositories.members.listIncludingHistory(household.id, { limit: 2, after: first.nextCursor! });
  expect(second.items).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(3);
  await expect(database.repositories.members.listIncludingHistory(household.id, { limit: 101 })).rejects.toThrow('page size');
});

test('transaction-only row locks serialize concurrent sequence allocation', async () => {
  const { createFictionalHousehold } = await import('@home-health/test-support');
  const { household, operator } = await createFictionalHousehold(database);
  const conversation = await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  await expect(database.repositories.conversations.lockByIdIncludingHistory(household.id, conversation.id)).rejects.toThrow('transaction');
  const allocated = await Promise.all(Array.from({ length: 6 }, () => database.unitOfWork(async (repositories) => {
    const locked = await repositories.conversations.lockByIdIncludingHistory(household.id, conversation.id);
    const sequence = locked!.nextSequence;
    await repositories.conversations.update(household.id, conversation.id, { nextSequence: String(BigInt(sequence) + 1n) });
    return sequence;
  })));
  expect(new Set(allocated).size).toBe(6);
  expect(await database.repositories.conversations.findByIdIncludingHistory(household.id, conversation.id)).toMatchObject({ nextSequence: '7' });
});

test('summary dependencies cannot invent a health event revision', async () => {
  const { createFictionalHousehold } = await import('@home-health/test-support');
  const { household, operator } = await createFictionalHousehold(database);
  const event = await database.repositories.healthEvents.create(household.id, { eventKind: 'symptom', eventSchemaVersion: 1, eventDataJson: {}, recordedByMemberId: operator.id, timePrecision: 'unknown', eventState: 'occurred', confirmationStatus: 'effective', statementKind: 'self_report', currentRevisionNo: 1 });
  const summary = await database.repositories.summaries.create(household.id, { summaryKind: 'member_period', memberId: operator.id, schemaVersion: 1, body: 'Fictional summary', indexJson: {}, status: 'active' });
  await expect(database.repositories.summaryDependencies.create(household.id, { summaryId: summary.id, healthEventId: event.id, healthEventRevisionNo: 99 })).rejects.toMatchObject({ code: '23503' });
});
