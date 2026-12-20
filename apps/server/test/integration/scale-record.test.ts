import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createReliableMessageIngress, RetrievalPlanner } from '@home-health/application';
import { createDatabase, type Database } from '@home-health/infrastructure';
import {
  closeTestDatabase, createFictionalHousehold, createTestDatabase, createTestSession,
  migrateTestDatabase, resetTestDatabase, type TestDatabaseContext,
} from '@home-health/test-support';
import { createKysely } from '../../../../packages/infrastructure/src/database/client';
import { recordScaleWeight } from '../../../../packages/infrastructure/src/database/scale-record';

let raw: TestDatabaseContext;
let db: ReturnType<typeof createKysely>;
let app: Database;
beforeAll(async () => {
  raw = await createTestDatabase();
  await migrateTestDatabase(raw);
  db = createKysely(process.env.TEST_DATABASE_URL!);
  app = createDatabase(process.env.TEST_DATABASE_URL!);
});
beforeEach(() => resetTestDatabase(raw));
afterAll(async () => {
  await app?.close();
  await db?.destroy();
  if (raw) {
    await resetTestDatabase(raw);
    await closeTestDatabase(raw);
  }
});

async function setup() {
  const { household, operator, subject } = await createFictionalHousehold(app);
  await app.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  return {
    householdId: household.id, operatorMemberId: operator.id, subjectId: subject.id,
    requestId: randomUUID(), grams: 23_450, measuredAt: new Date('2026-12-18T16:01:02.345Z'),
  };
}
const record = (input: Awaited<ReturnType<typeof setup>>) => db.transaction().execute(tx => recordScaleWeight(tx, input));

test('代家人称重后可按测量人、当地日期和体重检索，初始版本和审计指向同一设备来源', async () => {
  const input = await setup();
  const { householdId, operatorMemberId, subjectId, measuredAt } = input;
  await record(input);
  const search = (id: string) => app.retrieval.search({
    householdId, targetMemberIds: [id], partitions: ['effective'], categories: ['measurement'], queryText: '体重',
    from: '2026-12-19T00:00:00+08:00', to: '2026-12-20T00:00:00+08:00',
  }, 10);
  expect((await search(operatorMemberId)).items).toHaveLength(0);
  const { items } = await search(subjectId);
  expect(items).toMatchObject([{
    memberIds: [subjectId], recordedByMemberId: operatorMemberId, occurredAt: measuredAt.toISOString(),
    timePrecision: 'instant', timezone: 'Asia/Shanghai', currentVersion: 1, eventState: 'occurred',
  }]);
  const id = items[0]!.id;
  const [detail] = (await app.retrieval.expand(householdId, [id], 1)).items;
  expect(detail?.structuredData).toEqual({ metric: 'weight', unit: 'kg', value: 23.45, device: 'Welland FG2508WB' });
  expect(detail?.sourceEvidence).toMatchObject([{
    kind: 'message', location: { device: 'Welland FG2508WB', measuredAt: measuredAt.toISOString() },
    excerpt: expect.stringMatching(/测试受管理成员.*23\.45 公斤/),
  }]);
  const sourceItemId = detail!.evidenceSourceIds[0];
  expect(await app.repositories.healthEvents.findByIdIncludingHistory(householdId, id)).toMatchObject({ statementKind: 'external_data' });
  expect((await app.repositories.healthEventRevisions.listIncludingHistory(householdId)).items)
    .toMatchObject([{ healthEventId: id, sourceItemId, revisionNo: 1, operatorMemberId }]);
  expect((await app.repositories.auditEvents.listIncludingHistory(householdId)).items)
    .toMatchObject([{ targetId: id, sourceItemId, operationType: 'health_event.record', operatorMemberId }]);
});

test('只有操作者的聊天显示称重结果，后续对话仍只处理实际输入', async () => {
  const input = await setup();
  const { householdId, operatorMemberId } = input;
  const other = await app.repositories.members.create(householdId, {
    memberKind: 'login_capable', role: 'member', displayName: '另一成员', preferredName: '另一成员', status: 'active',
  });
  await app.repositories.conversations.create(householdId, { ownerMemberId: other.id });
  await record({ ...input, subjectId: other.id });
  const messages = (memberId: string) => app.queries.messages({ householdId, memberId }, { limit: 10 });
  expect((await messages(other.id)).items).toEqual([]);
  const { items } = await messages(operatorMemberId);
  expect(items).toMatchObject([{ content: { kind: 'text', text: expect.stringMatching(/沃莱 A1.*另一成员.*23\.45 公斤/) } }]);
  expect(await db.selectFrom('member_events').select(['member_id', 'event_type', 'payload_json']).execute())
    .toEqual([{ member_id: operatorMemberId, event_type: 'message_saved', payload_json: { messageId: items[0]!.id } }]);
  expect((await app.repositories.agentRuns.listIncludingHistory(householdId)).items).toEqual([]);
  expect((await app.repositories.taskRecords.listIncludingHistory(householdId)).items).toEqual([]);
  const { sessionId } = await createTestSession(app, householdId, operatorMemberId);
  const submitted = await createReliableMessageIngress(app.messageStore).submit(
    { householdId, operatorMemberId, sessionId }, { schemaVersion: 1, clientMessageKey: 'followup', text: '另一成员最近体重多少？' });
  const context = await app.agentRuns.inputs(await app.agentRuns.load(householdId, submitted.run.id));
  expect(context.messages.map(message => message.text)).toEqual(['另一成员最近体重多少？']);
  const intent = new RetrievalPlanner().plan({
    householdId, actorMemberId: operatorMemberId, members: context.members, queryText: context.messages[0]!.text,
    now: new Date(input.measuredAt.getTime() + 60_000),
  });
  expect((await app.retrieval.search(intent, 10)).items).toMatchObject([{ memberIds: [other.id], category: 'measurement' }]);
});

test('请求事务失败时整体回滚，给自己称重后重试和重复投递只保存一次', async () => {
  const initial = await setup();
  const input = { ...initial, subjectId: initial.operatorMemberId };
  await expect(db.transaction().execute(async tx => {
    await recordScaleWeight(tx, input);
    throw new Error('模拟事务失败');
  })).rejects.toThrow('模拟事务失败');
  expect(await db.selectFrom('health_events').select('id').execute()).toEqual([]);
  expect(await db.selectFrom('messages').select('id').execute()).toEqual([]);
  expect(await db.selectFrom('member_events').select('event_id').execute()).toEqual([]);
  await record(input);
  await record(input);
  await expect(record({ ...input, grams: 28_400 })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  expect(await db.selectFrom('health_event_members').select('member_id').execute()).toEqual([{ member_id: input.operatorMemberId }]);
  expect(await db.selectFrom('messages').select('sequence_no').execute()).toEqual([{ sequence_no: '1' }]);
  expect(await db.selectFrom('member_events').select('event_id').execute()).toHaveLength(1);
});

test('其他家庭或已停用的测量人以及无效读数均不能生成记录或消息', async () => {
  const input = await setup();
  const another = await setup();
  await expect(record({ ...input, subjectId: another.subjectId })).rejects.toThrow();
  await expect(record({ ...input, grams: 0 })).rejects.toThrow();
  await app.repositories.members.update(input.householdId, input.subjectId, { status: 'inactive' });
  await expect(record(input)).rejects.toThrow();
  expect(await db.selectFrom('messages').select('id').execute()).toEqual([]);
  expect(await db.selectFrom('health_events').select('id').execute()).toEqual([]);
});
