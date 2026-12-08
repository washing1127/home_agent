import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { ContextBudgetStrategy, DefaultRetrievalStrategy, RetrievalService } from '@home-health/application';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, fixtureId, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { createWorkerHealthContextTool } from '../../src/entrypoints/worker';

let raw: TestDatabaseContext, database: Database;
beforeAll(async () => { raw = await createTestDatabase(); await migrateTestDatabase(raw); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(raw));
afterAll(async () => { if (database) await database.close(); if (raw) { await resetTestDatabase(raw); await closeTestDatabase(raw); } });

function tool() {
  const retrieval = new RetrievalService(database.retrieval, new DefaultRetrievalStrategy(), new ContextBudgetStrategy({ maxCandidates: 50, maxDetails: 20, maxBytes: 100_000, maxTokens: 100_000 }));
  return createWorkerHealthContextTool(database, retrieval);
}
function context(householdId: string, operatorMemberId: string) {
  return { householdId, operatorMemberId, signal: new AbortController().signal, deadlineAt: new Date('2099-01-01'), resolveUrlRef: () => '' };
}

test('生产 Worker 的成员列表接线支持实际空关键词日期查询，重试仍成功且隔离家庭', async () => {
  const { household, operator, subject } = await createFictionalHousehold(database);
  const foreign = await createFictionalHousehold(database);
  const conversation = await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const message = fixtureId(), source = fixtureId(), event = fixtureId();
  await raw.query(`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text) VALUES($1,$2,$3,1,'user',$4,'text','虚构记录来源')`, [message, household.id, conversation.id, operator.id]);
  await raw.query(`INSERT INTO source_items(id,household_id,source_kind,message_id) VALUES($1,$2,'message',$3)`, [source, household.id, message]);
  await raw.query(`INSERT INTO health_events(id,household_id,event_kind,event_schema_version,event_data_json,recorded_by_member_id,occurred_start_at,time_precision,timezone,event_state,confirmation_status,statement_kind,current_revision_no,normalized_text) VALUES($1,$2,'measurement',1,'{}',$3,'2026-12-07T04:00:00Z','instant','Asia/Shanghai','occurred','effective','family_report',1,'虚构测量记录')`, [event, household.id, operator.id]);
  await raw.query(`INSERT INTO health_event_members(id,household_id,health_event_id,member_id,relation_kind) VALUES($1,$2,$3,$4,'subject')`, [fixtureId(), household.id, event, subject.id]);
  await raw.query(`INSERT INTO health_event_sources(id,household_id,health_event_id,source_item_id,usage_role) VALUES($1,$2,$3,$4,'external_data')`, [fixtureId(), household.id, event, source]);
  const query = tool(), input = { relatedMemberRefs: [subject.id], query: '', from: '2026-12-06T16:00:00.000Z', to: '2026-12-07T16:00:00.000Z' }, trusted = context(household.id, operator.id);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await query.execute(input, trusted);
    expect(result.data).toMatchObject({ records: [{ text: '虚构测量记录', members: [subject.preferredName], localDate: '2026-12-07' }], coverage: { includedCount: 1 } });
  }
  await expect(query.execute({ ...input, relatedMemberRefs: [foreign.subject.id] }, trusted)).rejects.toThrow();
  const empty = await query.execute({ ...input, from: '2026-12-07T16:00:00Z', to: '2026-12-08T16:00:00Z' }, trusted);
  expect(empty.data).toMatchObject({ records: [], coverage: { includedCount: 0 } });
});

test('扩展分页边界：生产列表读取第二页成员，不将合法成员误判为家庭外成员', async () => {
  // Synthetic boundary coverage only: a real household is not assumed to contain 100 members.
  const { household, operator } = await createFictionalHousehold(database);
  let last = operator;
  for (let index = 0; index < 100; index++) last = await database.repositories.members.create(household.id, { displayName: `虚构成员${index}`, preferredName: `虚构成员${index}`, memberKind: 'managed', role: 'member', status: 'active' });
  const page = await database.repositories.members.listIncludingHistory(household.id, { limit: 100 });
  expect(page.items.some(member => member.id === last.id)).toBe(false);
  expect(page.nextCursor).not.toBeNull();
  const result = await tool().execute({ relatedMemberRefs: [last.id], query: '' }, context(household.id, operator.id));
  expect(result.data).toMatchObject({ records: [] });
});
