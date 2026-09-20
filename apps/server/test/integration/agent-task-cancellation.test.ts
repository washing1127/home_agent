import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { AgentRunCoordinator, TaskDispatcher, TaskService, createReliableMessageIngress, createTaskRegistry } from '@home-health/application';
import type { FinalResponse, RunIdentity } from '../../../../packages/application/src/agent/types';
import { createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { registerAgentRunHandler } from '../../src/modules/agent/agent-run-handler';

let context: TestDatabaseContext, database: Database;
const response: FinalResponse = { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '已发布的虚构回复', evidenceRefs: [], receiptRefs: [] } };
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });

async function fixture(published: boolean) {
  const { household, operator } = await createFictionalHousehold(database);
  const device = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: '虚构取消设备', status: 'active' });
  const session = await database.repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: operator.id, credentialHash: 'fictional', expiresAt: new Date('2099-01-01') });
  await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const submitted = await createReliableMessageIngress(database.messageStore).submit({ householdId: household.id, operatorMemberId: operator.id, sessionId: session.id }, { schemaVersion: 1, clientMessageKey: 'cancel-worker', text: '虚构问题' });
  let run = await database.agentRuns.load(household.id, submitted.run.id);
  if (published) {
    for (const status of ['preparing_inputs', 'assembling_context', 'calling_model', 'composing_response'] as const) { await database.agentRuns.transition(run, status, 'test'); run = { ...run, status }; }
    await database.agentRuns.publishValidatedReply(run, response);
  }
  const task = (await database.taskRecovery.listPending())[0]!;
  expect(await database.taskRecovery.markQueued(task.id, task.claimId, newDatabaseId())).toBe(true);
  return { householdId: household.id, memberId: operator.id, run, task };
}
async function replyEvents(f: Awaited<ReturnType<typeof fixture>>) {
  const result = await database.memberEvents.replay({ householdId: f.householdId, memberId: f.memberId }, { limit: 100 });
  if (result.kind !== 'events') throw new Error('unexpected resync');
  return result.events.filter(event => event.eventType.startsWith('reply_'));
}

test.each(['after_publish', 'during_reclaimed_model', 'before_reclaimed_handler', 'between_checkpoint_and_store'] as const)('real TaskService dispatcher handler and Coordinator close a published reply on durable cancellation %s', async timing => {
  const f = await fixture(timing !== 'after_publish'), durable = database.agentRuns;
  let modelCalls = 0, requested = false;
  const requestCancellation = async () => { expect(await service.requestCancellation(f.task.id)).toBe(true); requested = true; };
  const store = {
    ...durable,
    async publishValidatedReply(...args: Parameters<typeof durable.publishValidatedReply>) { const value = await durable.publishValidatedReply(...args); if (timing === 'after_publish') await requestCancellation(); return value; },
    async assertCurrent(run: RunIdentity) { if (timing === 'between_checkpoint_and_store' && !requested) await requestCancellation(); return durable.assertCurrent(run); },
  };
  const coordinator = new AgentRunCoordinator({ store, model: { async invoke() { modelCalls++; if (timing === 'during_reclaimed_model') await requestCancellation(); return response; } } });
  const registry = createTaskRegistry(); registerAgentRunHandler(registry, { store, coordinator });
  const service = new TaskService(database.taskRuntime, new TaskDispatcher(registry));
  if (timing === 'before_reclaimed_handler') await requestCancellation();
  expect(await service.execute(f.task.envelope, 'current-worker', 60, 1)).toBe('ack');
  expect((await database.agentRuns.load(f.householdId, f.run.runId)).status).toBe('cancelled');
  expect((await database.repositories.taskRecords.findByIdIncludingHistory(f.householdId, f.task.id))).toMatchObject({ status: 'cancelled', leaseWorkerId: null, errorCategory: 'cancelled' });
  expect((await context.query('SELECT status FROM task_attempts WHERE task_record_id=$1', [f.task.id])).rows).toEqual([{ status: 'cancelled' }]);
  const events = await replyEvents(f);
  expect(events.map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk', 'reply_superseded']);
  expect(events.at(-1)).toMatchObject({ payload: { reason: 'run_cancelled' }, entityVersion: '3' });
  expect((await context.query('SELECT status FROM reply_streams WHERE run_id=$1', [f.run.runId])).rows).toEqual([{ status: 'superseded' }]);
  const message = (await database.queries.messages({ householdId: f.householdId, memberId: f.memberId }, { limit: 10 })).items[0]!;
  expect(message.assistantState).toBe('superseded');
  expect(message.content).toMatchObject({ kind: 'text', text: expect.stringContaining(response.message.text) });
  const beforeReplay = modelCalls;
  expect(await service.execute(f.task.envelope, 'redelivery-worker', 60, 2)).toBe('ack');
  expect(modelCalls).toBe(beforeReplay);
  expect(await replyEvents(f)).toEqual(events);
  if (timing === 'before_reclaimed_handler' || timing === 'between_checkpoint_and_store') expect(modelCalls).toBe(0);
});

test('cancelled current lease permits only idempotent cancellation cleanup and continues fencing ordinary writes', async () => {
  const f = await fixture(true), claimed = await database.taskRuntime.claim(f.task.envelope, 'current-worker', new Date(Date.now() + 60_000));
  if (claimed.status !== 'claimed') throw new Error('claim failed');
  const run = { ...f.run, lease: { taskRecordId: f.task.id, workerId: 'current-worker', version: claimed.leaseVersion } };
  await database.taskRuntime.requestCancellation(f.task.id);
  await expect(database.agentRuns.assertCurrent(run)).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
  await expect(database.agentRuns.saveProgress(run, { receipts: [] })).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
  await expect(database.agentRuns.publishValidatedReply(run, response)).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
  await expect(database.agentRuns.saveResponse(run, response, { receipts: [] }, 'completed')).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
  await expect(database.agentRuns.transition(run, 'failed_terminal', 'not_cancellation_cleanup')).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
  let enteredBusinessTransaction = false;
  await expect(database.agentRuns.services(run).unitOfWork(async () => { enteredBusinessTransaction = true; return undefined; })).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
  expect(enteredBusinessTransaction).toBe(false);
  expect(await database.agentRuns.transition(run, 'cancelled', 'TASK_CANCELLED')).toBe('cancelled');
  expect(await database.agentRuns.transition(run, 'cancelled', 'TASK_CANCELLED')).toBe('cancelled');
  expect((await replyEvents(f)).filter(event => event.eventType === 'reply_superseded')).toHaveLength(1);
});

test.each(['owner_changed', 'version_changed', 'expired'] as const)('cancel cleanup still rejects a %s lease without changing Run or visible reply', async invalidation => {
  const f = await fixture(true), claimed = await database.taskRuntime.claim(f.task.envelope, 'old-worker', new Date(Date.now() + 60_000));
  if (claimed.status !== 'claimed') throw new Error('claim failed');
  const run = { ...f.run, lease: { taskRecordId: f.task.id, workerId: 'old-worker', version: claimed.leaseVersion } };
  await database.taskRuntime.requestCancellation(f.task.id);
  if (invalidation === 'owner_changed') await context.query("UPDATE task_records SET lease_worker_id='new-worker' WHERE id=$1", [f.task.id]);
  if (invalidation === 'version_changed') await context.query('UPDATE task_records SET lease_version=lease_version+1 WHERE id=$1', [f.task.id]);
  if (invalidation === 'expired') await context.query("UPDATE task_records SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [f.task.id]);
  const taskBefore = await database.repositories.taskRecords.findByIdIncludingHistory(f.householdId, f.task.id);
  await expect(database.agentRuns.transition(run, 'cancelled', 'TASK_CANCELLED')).rejects.toMatchObject({ code: 'STALE_TASK_LEASE' });
  await expect(database.agentRuns.publishValidatedReply(run, response)).rejects.toMatchObject({ code: 'STALE_TASK_LEASE' });
  await expect(database.agentRuns.saveResponse(run, response, { receipts: [] }, 'completed')).rejects.toMatchObject({ code: 'STALE_TASK_LEASE' });
  expect((await database.agentRuns.load(f.householdId, f.run.runId)).status).toBe('composing_response');
  expect(await database.repositories.taskRecords.findByIdIncludingHistory(f.householdId, f.task.id)).toEqual(taskBefore);
  expect((await replyEvents(f)).map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk']);
  expect((await context.query('SELECT status FROM reply_streams WHERE run_id=$1', [f.run.runId])).rows).toEqual([{ status: 'started' }]);
});

test.each(['terminal_transition', 'retry_progress'] as const)('real TaskService closes the Run when cancellation arrives immediately before %s persistence', async boundary => {
  const f = await fixture(boundary === 'terminal_transition'), durable = database.agentRuns;
  const terminalAttempts: string[] = [];
  let requested = false;
  const requestCancellation = async () => { if (!requested) { expect(await service.requestCancellation(f.task.id)).toBe(true); requested = true; } };
  const store = {
    ...durable,
    async transition(...args: Parameters<typeof durable.transition>) { terminalAttempts.push(args[1]); if (boundary === 'terminal_transition' && args[1] === 'failed_terminal') await requestCancellation(); return durable.transition(...args); },
    async saveProgress(...args: Parameters<typeof durable.saveProgress>) { if (boundary === 'retry_progress' && args[1].attemptErrors?.length) await requestCancellation(); return durable.saveProgress(...args); },
  };
  const coordinator = new AgentRunCoordinator({ store, model: { async invoke() { throw new Error('fictional retryable model failure'); } } });
  const registry = createTaskRegistry(); registerAgentRunHandler(registry, { store, coordinator });
  const service = new TaskService(database.taskRuntime, new TaskDispatcher(registry));
  expect(await service.execute(f.task.envelope, 'current-worker', 60, 1)).toBe('ack');
  expect(requested).toBe(true);
  expect((await database.agentRuns.load(f.householdId, f.run.runId)).status).toBe('cancelled');
  expect(await database.repositories.taskRecords.findByIdIncludingHistory(f.householdId, f.task.id)).toMatchObject({ status: 'cancelled', errorCategory: 'cancelled' });
  const replies = await replyEvents(f);
  if (boundary === 'terminal_transition') {
    expect(terminalAttempts).toEqual(['failed_terminal', 'cancelled']);
    expect(replies.map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk', 'reply_superseded']);
    expect(replies.at(-1)).toMatchObject({ payload: { reason: 'run_cancelled' } });
    expect((await database.queries.messages({ householdId: f.householdId, memberId: f.memberId }, { limit: 10 })).items[0]).toMatchObject({ assistantState: 'superseded', content: { kind: 'text', text: response.message.text } });
  } else { expect(terminalAttempts.at(-1)).toBe('cancelled'); expect(replies).toEqual([]); }
});

test.each(['owner_changed', 'version_changed', 'expired'] as const)('Coordinator never retries terminalization after a %s lease rejection at commit', async invalidation => {
  const f = await fixture(true), durable = database.agentRuns;
  const claimed = await database.taskRuntime.claim(f.task.envelope, 'old-worker', new Date(Date.now() + 60_000));
  if (claimed.status !== 'claimed') throw new Error('claim failed');
  const terminalAttempts: string[] = [];
  const store = { ...durable, async transition(...args: Parameters<typeof durable.transition>) {
    terminalAttempts.push(args[1]);
    await database.taskRuntime.requestCancellation(f.task.id);
    if (invalidation === 'owner_changed') await context.query("UPDATE task_records SET lease_worker_id='new-worker' WHERE id=$1", [f.task.id]);
    if (invalidation === 'version_changed') await context.query('UPDATE task_records SET lease_version=lease_version+1 WHERE id=$1', [f.task.id]);
    if (invalidation === 'expired') await context.query("UPDATE task_records SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [f.task.id]);
    return durable.transition(...args);
  } };
  const coordinator = new AgentRunCoordinator({ store, model: { async invoke() { throw new Error('fictional final model failure'); } } });
  await expect(coordinator.execute(f.householdId, f.run.runId, { lease: { taskRecordId: f.task.id, workerId: 'old-worker', version: claimed.leaseVersion } })).rejects.toMatchObject({ code: 'STALE_TASK_LEASE' });
  expect(terminalAttempts).toEqual(['failed_terminal']);
  expect((await database.agentRuns.load(f.householdId, f.run.runId)).status).toBe('composing_response');
  expect((await replyEvents(f)).map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk']);
});
