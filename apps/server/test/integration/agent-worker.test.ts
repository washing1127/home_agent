import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { Type } from '@sinclair/typebox';
import { createDatabase, createPgBossTaskQueue, FakeModelProvider, FakeProgram, type Database } from '@home-health/infrastructure';
import { createReliableMessageIngress, ProviderRegistry, ProviderRouter } from '@home-health/application';
import { createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, createFictionalHousehold, type TestDatabaseContext } from '@home-health/test-support';
import { startWorker } from '../../src/entrypoints/worker';
import { publishPendingTasks } from '../../src/modules/maintenance/publish-pending';
let context: TestDatabaseContext, database: Database;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });
async function pending() {
  const { household, operator, subject } = await createFictionalHousehold(database);
  const device = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: '虚构设备', status: 'active' });
  const session = await database.repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: operator.id, credentialHash: 'fictional', expiresAt: new Date('2099-01-01') });
  await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const submitted = await createReliableMessageIngress(database.messageStore).submit({ householdId: household.id, operatorMemberId: operator.id, sessionId: session.id }, { schemaVersion: 1, clientMessageKey: 'worker', text: '虚构记录' });
  return { householdId: household.id, runId: submitted.run.id, operatorMemberId: operator.id, subjectMemberId: subject.id, messageId: submitted.message.id };
}
async function router(db: Database, program: FakeProgram) {
  const provider = new FakeModelProvider(program);
  const registry = await ProviderRegistry.build({ registrations: [{ providerType: 'model', adapterName: 'fake-model', adapterVersion: '1', capabilitiesSchema: Type.Object({}, { additionalProperties: false }), limitsSchema: Type.Object({}, { additionalProperties: false }), requiredSecretSlots: [], create: () => provider }], instances: [{ instanceName: 'fake', providerType: 'model', adapterName: 'fake-model', enabled: true, serviceOrModel: 'fake-v1', secretRefs: {}, capabilities: {}, limits: {} }], routes: { model: { preferred: 'fake', fallbacks: [], retry: { maxAttemptsPerProvider: 1, baseDelayMs: 1, maxDelayMs: 1 }, circuit: { failureThreshold: 3, cooldownMs: 10, probeLimit: 1 } } }, secrets: { async getRequired() { throw new Error('No secrets'); } } });
  return new ProviderRouter({ registry, audit: db.providerCallAudit });
}
const reply = { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '虚构查询回答', receiptRefs: [], evidenceRefs: [] } };
async function until(check: () => Promise<boolean>, limit = 120) { for (let i = 0; i < limit; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); } }
test('I5 真实Worker从agent队列领取消息任务，经Fake Provider与审计保存回复', async () => {
  const run = await pending(), program = new FakeProgram([{ kind: 'success', value: { output: JSON.stringify(reply) } }]);
  const worker = await startWorker(process.env.TEST_DATABASE_URL!, { agent: { createRouter: db => router(db, program) } });
  try {
    await until(async () => (await database.agentRuns.load(run.householdId, run.runId)).status === 'completed', 120);
    expect((await database.agentRuns.load(run.householdId, run.runId)).status).toBe('completed');
    expect(program.calls).toHaveLength(1);
    expect((await database.repositories.modelCalls.listIncludingHistory(run.householdId)).items).toHaveLength(1);
    expect((await database.repositories.messages.listIncludingHistory(run.householdId)).items.filter(message => message.role === 'assistant')).toHaveLength(1);
  } finally { await worker.stop(); }
}, 30_000);

test('I1 实际任务尝试失败后重新发布，以新租约重试模型并完成同一Run', async () => {
  const run = await pending(), program = new FakeProgram([{ kind: 'failure', error: { category: 'network', code: 'TEMPORARY', retryable: true, switchProviderAllowed: false, safeMessage: '虚构临时错误' } }, { kind: 'success', value: { output: JSON.stringify(reply) } }]);
  const worker = await startWorker(process.env.TEST_DATABASE_URL!, { agent: { createRouter: db => router(db, program), retryDelaysSeconds: [1, 1, 1] } });
  const queue = await createPgBossTaskQueue(process.env.TEST_DATABASE_URL!).start();
  try {
    await until(async () => (await database.repositories.taskRecords.listIncludingHistory(run.householdId)).items.some(task => task.taskType === 'agent.run' && task.status === 'waiting_retry'), 120);
    expect(program.calls).toHaveLength(1);
    expect((await database.agentRuns.load(run.householdId, run.runId)).status).toBe('calling_model');
    await new Promise(resolve => setTimeout(resolve, 1200));
    await database.taskRecovery.reconcileExpired(); await publishPendingTasks(database.taskRecovery, queue);
    await until(async () => (await database.agentRuns.load(run.householdId, run.runId)).status === 'completed', 120);
    expect((await database.agentRuns.load(run.householdId, run.runId)).status).toBe('completed'); expect(program.calls).toHaveLength(2);
    const tasks = (await database.repositories.taskRecords.listIncludingHistory(run.householdId)).items.filter(task => task.taskType === 'agent.run');
    expect(tasks[0]).toMatchObject({ status: 'succeeded', attemptCount: 2, leaseVersion: 2 });
  } finally { await worker.stop(); await queue.stop(); }
}, 35_000);

test('I3 真实Worker重试时剔除已撤回检索项并保持存活引用稳定', async () => {
  const run = await pending();
  const source = await database.repositories.sourceItems.create(run.householdId, { sourceKind: 'message', messageId: run.messageId });
  const withdrawnId = '20000000-0000-7000-8000-000000000101', survivingId = '20000000-0000-7000-8000-000000000102';
  await context.query(`INSERT INTO health_events(id,household_id,event_kind,event_schema_version,event_data_json,recorded_by_member_id,occurred_start_at,time_precision,event_state,confirmation_status,statement_kind,current_revision_no,normalized_text) VALUES ($1,$3,'measurement',1,'{"value":39}',$4,'2026-09-18T02:00:00Z','instant','occurred','effective','family_report',1,'虚构记录 高热'),($2,$3,'measurement',1,'{"value":38}',$4,'2026-09-18T01:00:00Z','instant','occurred','effective','family_report',1,'虚构记录 发热')`, [withdrawnId, survivingId, run.householdId, run.operatorMemberId]);
  await context.query(`INSERT INTO health_event_members(id,household_id,health_event_id,member_id,relation_kind) VALUES ('20000000-0000-7000-8000-000000000201',$1,$2,$3,'subject'),('20000000-0000-7000-8000-000000000202',$1,$4,$3,'subject')`, [run.householdId, withdrawnId, run.operatorMemberId, survivingId]);
  await context.query(`INSERT INTO health_event_sources(id,household_id,health_event_id,source_item_id,usage_role) VALUES ('20000000-0000-7000-8000-000000000301',$1,$2,$4,'original_statement'),('20000000-0000-7000-8000-000000000302',$1,$3,$4,'original_statement')`, [run.householdId, withdrawnId, survivingId, source.id]);
  const seeded = await database.retrieval.search({ householdId: run.householdId, targetMemberIds: [run.operatorMemberId], queryText: '', partitions: ['effective'], includeHouseholdEvents: true }, 10);
  expect(seeded.items.map(item => item.id)).toEqual([withdrawnId, survivingId]);
  const program = new FakeProgram([{ kind: 'failure', error: { category: 'network', code: 'TEMPORARY', retryable: true, switchProviderAllowed: false, safeMessage: '虚构临时错误' } }, { kind: 'success', value: { output: JSON.stringify(reply) } }]);
  const requests: unknown[] = [], originalRun = program.run.bind(program);
  program.run = ((...args: Parameters<typeof program.run>) => { requests.push(args[4]); return originalRun(...args); }) as typeof program.run;
  const worker = await startWorker(process.env.TEST_DATABASE_URL!, { agent: { createRouter: db => router(db, program), retryDelaysSeconds: [1, 1, 1] } });
  const queue = await createPgBossTaskQueue(process.env.TEST_DATABASE_URL!).start();
  try {
    await until(async () => (await database.repositories.taskRecords.listIncludingHistory(run.householdId)).items.some(task => task.taskType === 'agent.run' && task.status === 'waiting_retry'), 60);
    expect(requests).toHaveLength(1);
    const firstProgress = (await database.agentRuns.load(run.householdId, run.runId)).progress;
    expect(firstProgress.retrievalContext).toHaveLength(2);
    const survivingRef = Object.entries(firstProgress.retrievalTargetBindings ?? {}).find(([, id]) => id === survivingId)?.[0];
    expect(survivingRef).toMatch(/^retrieval-object-/);
    const firstRequest = JSON.parse(String((requests[0] as { input: string }).input));
    expect(firstRequest.retrievedContext).toHaveLength(2);

    await context.query(`UPDATE health_events SET confirmation_status='withdrawn' WHERE id=$1`, [withdrawnId]);
    await context.query(`UPDATE health_events SET occurred_start_at='2026-09-18T03:00:00Z' WHERE id=$1`, [survivingId]);
    await new Promise(resolve => setTimeout(resolve, 1200));
    await database.taskRecovery.reconcileExpired(); await publishPendingTasks(database.taskRecovery, queue);
    await until(async () => (await database.agentRuns.load(run.householdId, run.runId)).status === 'completed', 60);

    const restored = await database.agentRuns.load(run.householdId, run.runId);
    expect(restored.progress.retrievalContext?.map(item => item.targetRef)).toEqual([survivingRef]);
    expect(restored.progress.retrievalTargetBindings?.[survivingRef!]).toBe(survivingId);
    expect(restored.progress.retrievalCoverage).toMatchObject({ truncated: true, includedCount: 1 });
    expect(restored.progress.retrievalCoverage?.truncationReasons).toContain('stale_snapshot');
    const retryRequest = JSON.parse(String((requests[1] as { input: string }).input));
    expect(retryRequest.retrievedContext.map((item: { targetRef: string }) => item.targetRef)).toEqual([survivingRef]);
  } finally { await worker.stop(); await queue.stop(); }
}, 30_000);

test('R2 实际ModelTurnEngine拒绝的伪造proposal仍有审计且没有执行', async () => {
  const run = await pending(), raw = { ...reply, kind: 'action_proposals', message: undefined, proposals: [{ action: 'health_event.record', operatorMemberId: 'forged' }] };
  const program = new FakeProgram([{ kind: 'success', value: { output: JSON.stringify(raw) } }]);
  const worker = await startWorker(process.env.TEST_DATABASE_URL!, { agent: { createRouter: db => router(db, program) } });
  try {
    await until(async () => (await database.agentRuns.load(run.householdId, run.runId)).status === 'failed_terminal', 60);
    expect((await database.agentRuns.load(run.householdId, run.runId)).status).toBe('failed_terminal');
    const proposals = (await database.repositories.actionProposals.listIncludingHistory(run.householdId)).items;
    expect(proposals).toHaveLength(1); expect(proposals[0]?.validationStatus).toBe('rejected');
    expect((await database.repositories.actionExecutions.listIncludingHistory(run.householdId)).items).toHaveLength(0);
  } finally { await worker.stop(); }
}, 20_000);
