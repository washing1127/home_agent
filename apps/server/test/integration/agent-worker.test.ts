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
  const { household, operator } = await createFictionalHousehold(database);
  const device = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: '虚构设备', status: 'active' });
  const session = await database.repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: operator.id, credentialHash: 'fictional', expiresAt: new Date('2099-01-01') });
  await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const submitted = await createReliableMessageIngress(database.messageStore).submit({ householdId: household.id, operatorMemberId: operator.id, sessionId: session.id }, { schemaVersion: 1, clientMessageKey: 'worker', text: '虚构记录' });
  return { householdId: household.id, runId: submitted.run.id };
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
    await until(async () => (await database.agentRuns.load(run.householdId, run.runId)).status === 'completed', 60);
    expect((await database.agentRuns.load(run.householdId, run.runId)).status).toBe('completed');
    expect(program.calls).toHaveLength(1);
    expect((await database.repositories.modelCalls.listIncludingHistory(run.householdId)).items).toHaveLength(1);
    expect((await database.repositories.messages.listIncludingHistory(run.householdId)).items.filter(message => message.role === 'assistant')).toHaveLength(1);
  } finally { await worker.stop(); }
}, 20_000);

test('I1 实际任务尝试失败后重新发布，以新租约重试模型并完成同一Run', async () => {
  const run = await pending(), program = new FakeProgram([{ kind: 'failure', error: { category: 'network', code: 'TEMPORARY', retryable: true, switchProviderAllowed: false, safeMessage: '虚构临时错误' } }, { kind: 'success', value: { output: JSON.stringify(reply) } }]);
  const worker = await startWorker(process.env.TEST_DATABASE_URL!, { agent: { createRouter: db => router(db, program), retryDelaysSeconds: [1, 1, 1] } });
  const queue = await createPgBossTaskQueue(process.env.TEST_DATABASE_URL!).start();
  try {
    await until(async () => (await database.repositories.taskRecords.listIncludingHistory(run.householdId)).items.some(task => task.taskType === 'agent.run' && task.status === 'waiting_retry'), 60);
    expect(program.calls).toHaveLength(1);
    expect((await database.agentRuns.load(run.householdId, run.runId)).status).toBe('calling_model');
    await new Promise(resolve => setTimeout(resolve, 1200));
    await database.taskRecovery.reconcileExpired(); await publishPendingTasks(database.taskRecovery, queue);
    await until(async () => (await database.agentRuns.load(run.householdId, run.runId)).status === 'completed', 60);
    expect((await database.agentRuns.load(run.householdId, run.runId)).status).toBe('completed'); expect(program.calls).toHaveLength(2);
    const tasks = (await database.repositories.taskRecords.listIncludingHistory(run.householdId)).items.filter(task => task.taskType === 'agent.run');
    expect(tasks[0]).toMatchObject({ status: 'succeeded', attemptCount: 2, leaseVersion: 2 });
  } finally { await worker.stop(); await queue.stop(); }
}, 25_000);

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
