import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { createHealthEventService, createReliableMessageIngress, type BusinessCommand } from '@home-health/application';
import { createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, createFictionalHousehold, createTestSession, type TestDatabaseContext } from '@home-health/test-support';

let context: TestDatabaseContext, database: Database;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });

test('日精度更正持久化绝对日期和时区，重试不重复修订或改变成员', async () => {
  const f = await createFictionalHousehold(database), session = await createTestSession(database, f.household.id, f.operator.id);
  const r = database.repositories;
  await r.conversations.create(f.household.id, { ownerMemberId: f.operator.id });
  const identity = { householdId: f.household.id, operatorMemberId: f.operator.id, sessionId: session.sessionId };
  const ingress = createReliableMessageIngress(database.messageStore);
  const sent = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'fictional-date', text: '虚构成员那天状态正常' });
  const source = await r.sourceItems.create(f.household.id, { sourceKind: 'message', messageId: sent.message.id });
  const actor = { householdId: f.household.id, operatorMemberId: f.operator.id, role: 'member' as const, timezone: 'Asia/Shanghai' };
  const service = createHealthEventService({ unitOfWork: database.unitOfWork, newId: newDatabaseId, now: () => new Date(), directRecording: true });
  const conversationId = (await r.messages.findByIdIncludingHistory(f.household.id, sent.message.id))!.conversationId;
  const created = await service.execute(actor, { conversationId, sourceMessageId: sent.message.id, runId: sent.run.id, idempotencyKey: 'create-date', proposal: { proposalKey: 'create-date', action: 'health_event.record', actionVersion: 1, sourceRefs: [source.id], payload: { relatedMemberRefs: [f.subject.id], eventKind: 'daily_health', eventState: 'occurred', statementKind: 'family_report', detailsSchemaVersion: 1, details: { text: '虚构状态正常' }, occurredAt: { originalExpression: '那天', precision: 'day', timezone: 'UTC' } } } });
  expect(created.status).toBe('succeeded');
  const id = created.result!.objectRef!;
  const correction = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'fictional-date-correction', text: '更正为今早，按上海时间' });
  await context.query('UPDATE messages SET created_at=$1 WHERE id=$2', [new Date('2026-09-18T02:00:00Z'), correction.message.id]);
  const correctionSource = await r.sourceItems.create(f.household.id, { sourceKind: 'message', messageId: correction.message.id });
  const command: BusinessCommand = { conversationId, sourceMessageId: correction.message.id, runId: correction.run.id, idempotencyKey: 'correct-date', proposal: { proposalKey: 'correct-date', action: 'health_event.correct', actionVersion: 1, sourceRefs: [correctionSource.id], payload: { target: { targetRef: id, expectedVersion: 1 }, correctionReason: '虚构日期更正', replace: { occurredAt: { originalExpression: '今早', precision: 'day', timezone: 'Asia/Shanghai' } } } } };
  const result = await service.execute(actor, command);
  expect(result.status).toBe('succeeded');
  expect(await service.execute(actor, command)).toEqual(result);
  expect(await r.healthEvents.findByIdIncludingHistory(f.household.id, id)).toMatchObject({ occurredStartAt: new Date('2026-09-17T16:00:00Z'), timezone: 'Asia/Shanghai', timePrecision: 'day', originalTimeExpression: '今早', currentRevisionNo: 2, eventDataJson: { text: '虚构状态正常' } });
  expect((await r.healthEventRevisions.listIncludingHistory(f.household.id)).items).toHaveLength(2);
  expect((await r.healthEventMembers.listIncludingHistory(f.household.id)).items.map(member => member.memberId)).toEqual([f.subject.id]);
  expect((await r.healthEventSources.listIncludingHistory(f.household.id)).items.filter(item => item.usageRole === 'correction_basis')).toHaveLength(1);
  expect((await r.auditEvents.listIncludingHistory(f.household.id)).items.filter(item => item.operationType === 'health_event.correct')).toHaveLength(1);
}, 20000);
