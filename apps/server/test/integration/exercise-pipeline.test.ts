import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { AgentRunCoordinator, createReliableMessageIngress, defaultHarnessProfile } from '@home-health/application';
import type { ActionProposal, JsonValue } from '@home-health/contracts';
import { createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, createFictionalHousehold, createTestSession, type TestDatabaseContext } from '@home-health/test-support';

let context: TestDatabaseContext, database: Database;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });
const training = () => ({ exercises: [{ name: '虚构深蹲', sets: [{ weight: 30, reps: 8, unit: 'kg' }, { weight: 35, reps: 6, unit: 'kg' }] }, { name: '虚构提踵', reps: [12, 14] }] });
async function fixture() {
  const family = await createFictionalHousehold(database);
  const session = await createTestSession(database, family.household.id, family.operator.id);
  await database.repositories.conversations.create(family.household.id, { ownerMemberId: family.operator.id });
  return { ...family, identity: { householdId: family.household.id, operatorMemberId: family.operator.id, sessionId: session.sessionId } };
}

test.each([false, true])('persisted training remains readable and isolated after final-model failure=%s and run replay', async finalFailure => {
  const f = await fixture(), r = database.repositories;
  const sent = await createReliableMessageIngress(database.messageStore).submit(f.identity, { schemaVersion: 1, clientMessageKey: 'fictional-training', text: '帮相关成员记一下今天虚构训练：深蹲30公斤8次、35公斤6次，提踵12次和14次。' });
  let decisions = 0;
  const coordinator = new AgentRunCoordinator({ store: database.agentRuns, harnessProfile: defaultHarnessProfile(), model: { async invoke(run, request) {
    if (request.purpose === 'decide_next_step') {
      decisions++;
      const memberRef = [...run.memberRefs].find(([, id]) => id === f.subject.id)![0];
      return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'action_proposals', proposals: [{ proposalKey: 'training', action: 'health_event.record', actionVersion: 1, sourceRefs: [request.currentMessageRef!], payload: { relatedMemberRefs: [memberRef], eventKind: 'exercise', eventState: 'occurred', statementKind: 'family_report', detailsSchemaVersion: 1, occurredAt: { originalExpression: '今天', precision: 'day', timezone: 'Asia/Shanghai' }, details: training() } }] };
    }
    if (finalFailure) throw new Error('fictional model unavailable');
    return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '已记录虚构训练', receiptRefs: request.priorReceipts.map(receipt => receipt.receiptRef), evidenceRefs: [] } };
  } } });
  expect(await coordinator.execute(f.household.id, sent.run.id)).toEqual({ status: 'completed' });
  expect(await coordinator.execute(f.household.id, sent.run.id)).toEqual({ status: 'completed' });
  expect(decisions).toBe(1);
  const saved = await database.agentRuns.load(f.household.id, sent.run.id), text = saved.progress.finalResponse!.message.text;
  expect(text).toContain('已记录'); expect(text).toContain('相关成员'); expect(text).toContain('虚构深蹲');
  expect(text).toContain('30公斤 × 8次'); expect(text).toContain('35公斤 × 6次'); expect(text).toContain('虚构提踵'); expect(text).not.toContain('体重');
  expect((await r.healthEvents.listIncludingHistory(f.household.id)).items).toEqual([expect.objectContaining({ confirmationStatus: 'effective', recordedByMemberId: f.operator.id, eventDataJson: training() })]);
  expect((await r.healthEventMembers.listIncludingHistory(f.household.id)).items.map(row => row.memberId)).toEqual([f.subject.id]);
  expect((await r.confirmationRequests.listIncludingHistory(f.household.id)).items).toHaveLength(0);
  expect((await r.actionExecutions.listIncludingHistory(f.household.id)).items).toHaveLength(1);
  const page = await database.queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 });
  expect(page.items.filter(row => row.role === 'assistant')).toHaveLength(1);
}, 20000);

test.each([{ bodyWeight: 72 }, { diagnosis: '虚构待核实诊断' }])('direct recording keeps member contents separate and replay idempotent: %j', async sensitive => {
  const f = await fixture(), r = database.repositories;
  const sent = await createReliableMessageIngress(database.messageStore).submit(f.identity, { schemaVersion: 1, clientMessageKey: 'fictional-mixed-training', text: '虚构测试：分别记录相关成员训练和记录者含待核实信息的训练。' });
  const coordinator = new AgentRunCoordinator({ store: database.agentRuns, harnessProfile: defaultHarnessProfile(), model: { async invoke(run, request) {
    if (request.purpose === 'decide_next_step') {
      const subjectRef = [...run.memberRefs].find(([, id]) => id === f.subject.id)![0];
      const make = (key: string, memberRef: string, details: JsonValue): ActionProposal => ({ proposalKey: key, action: 'health_event.record', actionVersion: 1, sourceRefs: [request.currentMessageRef!], payload: { relatedMemberRefs: [memberRef], eventKind: 'exercise', eventState: 'occurred', statementKind: 'family_report', detailsSchemaVersion: 1, occurredAt: { originalExpression: '今天', precision: 'day', timezone: 'Asia/Shanghai' }, details } });
      return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'action_proposals', proposals: [make('ordinary', subjectRef, training()), make('sensitive', request.identity!.operatorMemberRef, { ...training(), ...sensitive } as JsonValue)] };
    }
    return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '所有训练已保存。', receiptRefs: request.priorReceipts.map(receipt => receipt.receiptRef), evidenceRefs: [] } };
  } } });
  expect(await coordinator.execute(f.household.id, sent.run.id)).toEqual({ status: 'completed' });
  expect(await coordinator.execute(f.household.id, sent.run.id)).toEqual({ status: 'completed' });
  const events = (await r.healthEvents.listIncludingHistory(f.household.id)).items;
  expect(events).toHaveLength(2);
  const memberships = (await r.healthEventMembers.listIncludingHistory(f.household.id)).items;
  expect(memberships.filter(row => row.memberId === f.subject.id).map(row => events.find(event => event.id === row.healthEventId)?.confirmationStatus)).toEqual(['effective']);
  expect(memberships.filter(row => row.memberId === f.operator.id).map(row => events.find(event => event.id === row.healthEventId)?.confirmationStatus)).toEqual(['effective']);
  expect((await r.confirmationRequests.listIncludingHistory(f.household.id)).items).toHaveLength(0);
  const state = await database.queries.state({ householdId: f.household.id, memberId: f.operator.id });
  expect(state.confirmations).toHaveLength(0);
  const subjectEventId = memberships.find(row => row.memberId === f.subject.id)!.healthEventId;
  const actorEventId = memberships.find(row => row.memberId === f.operator.id)!.healthEventId;
  expect(events.find(row => row.id === subjectEventId)?.eventDataJson).toEqual(training());
  expect(events.find(row => row.id === actorEventId)?.eventDataJson).toEqual({ ...training(), ...sensitive });
  expect((await r.actionExecutions.listIncludingHistory(f.household.id)).items).toHaveLength(2);
}, 20000);
