import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { AgentRunCoordinator, createReliableMessageIngress } from '@home-health/application';
import type { FinalResponse } from '../../../../packages/application/src/agent/types';
import { MODEL_TURN_PROTOCOL } from '@home-health/contracts';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { formatSseFrame } from '../../src/modules/events/sse-route';

let context: TestDatabaseContext | undefined;
let database: Database | undefined;
const db = () => { if (!database) throw new Error('database unavailable'); return database; };
const valid = (text = '安全回复') : FinalResponse => ({ protocol: MODEL_TURN_PROTOCOL, kind: 'final_response', schemaVersion: 1, message: { text, evidenceRefs: [], receiptRefs: [] } });

beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(async () => { if (context) await resetTestDatabase(context); });
afterAll(async () => { if (database) await database.close(); if (context) { await resetTestDatabase(context); await closeTestDatabase(context); } });

async function fixture(key = 'message') {
  const { household, operator } = await createFictionalHousehold(db());
  const device = await db().repositories.devices.create(household.id, { memberId: operator.id, displayName: '虚构设备', status: 'active' });
  const session = await db().repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: operator.id, credentialHash: 'fictional', expiresAt: new Date('2099-01-01') });
  await db().repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const submitted = await createReliableMessageIngress(db().messageStore).submit({ householdId: household.id, operatorMemberId: operator.id, sessionId: session.id }, { schemaVersion: 1, clientMessageKey: key, text: '虚构问题' });
  return { household, operator, session, submitted };
}
const replyEvents = async (householdId: string, memberId: string) => {
  const result = await db().memberEvents.replay({ householdId, memberId }, { limit: 100 });
  if (result.kind !== 'events') throw new Error('unexpected resync');
  return result.events.filter(event => event.eventType.startsWith('reply_'));
};
const expectOnlySafeFailure = async (householdId: string, memberId: string, triggerMessageId: string) => {
  expect(await replyEvents(householdId, memberId)).toEqual([]);
  expect((await context!.query('SELECT id FROM reply_streams WHERE household_id=$1', [householdId])).rows).toEqual([]);
  // Reject every byte of the invalid model output while retaining a single safe failure notice.
  expect((await context!.query("SELECT original_text,assistant_status,assistant_visible,reply_to_message_id FROM messages WHERE role='assistant' AND household_id=$1", [householdId])).rows).toEqual([{
    original_text: '消息已保存，但本次处理未完成。请稍后查看或继续询问。',
    assistant_status: 'failed', assistant_visible: true, reply_to_message_id: triggerMessageId,
  }]);
  expect((await db().queries.messages({ householdId, memberId }, { limit: 10 })).items.filter(item => item.role === 'assistant')).toEqual([
    expect.objectContaining({ assistantState: 'failed', content: { kind: 'text', text: '消息已保存，但本次处理未完成。请稍后查看或继续询问。' } }),
  ]);
};

test('validated rendered final response persists stable started chunk completed lifecycle without a socket', async () => {
  const f = await fixture();
  const coordinator = new AgentRunCoordinator({ store: db().agentRuns, model: { async invoke() { return valid('安全回复\nid: forged\nevent: forged'); } } });
  await expect(coordinator.execute(f.household.id, f.submitted.run.id)).resolves.toMatchObject({ status: 'completed' });
  const events = await replyEvents(f.household.id, f.operator.id);
  expect(events.map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk', 'reply_completed']);
  expect(events.map(event => event.entityVersion)).toEqual(['1', '2', '3']);
  expect(events[1]).toMatchObject({ payload: { runId: f.submitted.run.id, chunkIndex: 0 } });
  const publishedText = events[1]!.eventType === 'reply_chunk' ? events[1]!.payload.text : '';
  expect(publishedText).toContain('安全回复\nid: forged\nevent: forged');
  expect(publishedText).toContain('本轮没有执行记录');
  expect(events[2]).toMatchObject({ payload: { runId: f.submitted.run.id } });
  expect(new Set(events.map(event => 'streamId' in event.payload ? event.payload.streamId : undefined))).toHaveLength(1);
  const rows = await context!.query<{ assistant_status: string; assistant_visible: boolean; original_text: string }>("SELECT assistant_status,assistant_visible,original_text FROM messages WHERE role='assistant'");
  expect(rows.rows).toEqual([{ assistant_status: 'complete', assistant_visible: true, original_text: publishedText }]);
  if (events[2]?.eventType === 'reply_completed') expect(events[2].payload.textSha256).toBe(createHash('sha256').update(publishedText).digest('hex'));
  expect(JSON.stringify(events)).not.toMatch(/tool|provider|prompt|receiptRefs|evidenceRefs/);
  const frame = formatSseFrame(events[1]!);
  expect(frame.split('\n').filter(line => line.startsWith('id: '))).toHaveLength(1);
  expect(frame.split('\n').filter(line => line.startsWith('event: '))).toHaveLength(1);
  expect(frame).toContain('\\nid: forged\\nevent: forged');
});

test('malformed final response publishes no reply lifecycle', async () => {
  const malformed = await fixture('malformed');
  const bad = new AgentRunCoordinator({ store: db().agentRuns, model: { async invoke() { return { ...valid(), unknown: true }; } }, maxTurns: 1 });
  await bad.execute(malformed.household.id, malformed.submitted.run.id, { finalAttempt: true });
  await expectOnlySafeFailure(malformed.household.id, malformed.operator.id, malformed.submitted.message.id);
});

test.each([
  ['invalid-evidence', { ...valid(), message: { text: '无效', evidenceRefs: ['unknown'], receiptRefs: [] } }],
  ['invalid-receipt', { ...valid(), message: { text: '无效', evidenceRefs: [], receiptRefs: ['unknown'] } }],
] as [string, FinalResponse][])('%s publishes no reply lifecycle', async (key, output) => {
  const f = await fixture(key);
  const coordinator = new AgentRunCoordinator({ store: db().agentRuns, model: { async invoke() { return output; } }, maxTurns: 1 });
  await coordinator.execute(f.household.id, f.submitted.run.id, { finalAttempt: true });
  await expectOnlySafeFailure(f.household.id, f.operator.id, f.submitted.message.id);
});

test('non-final output while composing publishes no reply lifecycle', async () => {
  const f = await fixture('non-final');
  let run = await db().agentRuns.load(f.household.id, f.submitted.run.id);
  for (const status of ['preparing_inputs', 'assembling_context', 'calling_model', 'composing_response'] as const) { await db().agentRuns.transition(run, status, 'test'); run = { ...run, status }; }
  const coordinator = new AgentRunCoordinator({ store: db().agentRuns, model: { async invoke() { return { protocol: MODEL_TURN_PROTOCOL, kind: 'tool_requests' as const, schemaVersion: 1 as const, requests: [{ requestKey: 'request-1', tool: 'health.timeline.query', toolVersion: 1, arguments: {}, reasonCode: 'test' }] }; } }, maxTurns: 1 });
  await coordinator.execute(f.household.id, f.submitted.run.id, { finalAttempt: true });
  await expectOnlySafeFailure(f.household.id, f.operator.id, f.submitted.message.id);
});

test('rendered response overflow is rejected before publication', async () => {
  const f = await fixture('overflow');
  const coordinator = new AgentRunCoordinator({ store: db().agentRuns, model: { async invoke() { return valid('甲'.repeat(15_990)); } }, maxTurns: 1 });
  await coordinator.execute(f.household.id, f.submitted.run.id, { finalAttempt: true });
  await expectOnlySafeFailure(f.household.id, f.operator.id, f.submitted.message.id);
});

test('publishing is idempotent and a newer message supersedes the visible draft exactly once', async () => {
  const f = await fixture('visible');
  const store = db().agentRuns;
  const publish = store.publishValidatedReply;
  if (!publish) throw new Error('reply publisher unavailable');
  let run = await db().agentRuns.load(f.household.id, f.submitted.run.id);
  for (const status of ['preparing_inputs', 'assembling_context', 'calling_model', 'composing_response'] as const) { await db().agentRuns.transition(run, status, 'test'); run = { ...run, status }; }
  const first = await publish(run, valid('已展示片段'));
  expect(await publish(run, valid('已展示片段'))).toEqual(first);
  const reclaimed = await store.load(f.household.id, f.submitted.run.id);
  await expect(publish(reclaimed, valid('崩溃恢复后的不同合法回复'))).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  await expect(store.saveResponse(reclaimed, valid('崩溃恢复后的不同合法回复'), { receipts: [] }, 'completed')).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  expect((await context!.query<{ original_text: string; status: string }>('SELECT m.original_text,r.status FROM reply_streams r JOIN messages m ON m.id=r.message_id WHERE r.id=$1', [first.streamId])).rows[0]).toEqual({ original_text: '已展示片段', status: 'started' });
  expect((await replyEvents(f.household.id, f.operator.id)).map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk']);
  expect((await db().queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 })).items[0]).toEqual(expect.objectContaining({ id: first.messageId, assistantState: 'streaming' }));
  await createReliableMessageIngress(db().messageStore).submit({ householdId: f.household.id, operatorMemberId: f.operator.id, sessionId: f.session.id }, { schemaVersion: 1, clientMessageKey: 'newer', text: '新消息' });
  const events = await replyEvents(f.household.id, f.operator.id);
  expect(events.map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk', 'reply_superseded']);
  expect((await context!.query<{ assistant_status: string; assistant_visible: boolean }>('SELECT assistant_status,assistant_visible FROM messages WHERE id=$1', [first.messageId])).rows[0]).toEqual({ assistant_status: 'superseded', assistant_visible: true });
  await expect(publish(run, valid('迟到'))).rejects.toMatchObject({ code: 'RUN_SUPERSEDED' });
  await expect(db().agentRuns.saveResponse(run, valid('迟到'), { receipts: [] }, 'completed')).rejects.toMatchObject({ code: 'RUN_SUPERSEDED' });
});

test('superseding before any validated reply creates no assistant bubble or reply event', async () => {
  const f = await fixture('unshown');
  await createReliableMessageIngress(db().messageStore).submit({ householdId: f.household.id, operatorMemberId: f.operator.id, sessionId: f.session.id }, { schemaVersion: 1, clientMessageKey: 'newer-unshown', text: '新消息' });
  expect(await replyEvents(f.household.id, f.operator.id)).toEqual([]);
  expect((await context!.query("SELECT id FROM messages WHERE role='assistant' AND household_id=$1", [f.household.id])).rows).toEqual([]);
});

test('reply stream rejects a run from another conversation and a mismatched processing version', async () => {
  const f = await fixture('constraint');
  const run = await db().agentRuns.load(f.household.id, f.submitted.run.id);
  const otherMemberId = '00000000-0000-7000-8000-000000000990';
  const otherConversationId = '00000000-0000-7000-8000-000000000989';
  await context!.query(`INSERT INTO members (id,household_id,member_kind,role,display_name,preferred_name,status)
    VALUES ($1,$2,'login_capable','member','另一成员','另一成员','active')`, [otherMemberId, f.household.id]);
  await context!.query(`INSERT INTO conversations (id,household_id,owner_member_id)
    VALUES ($1,$2,$3)`, [otherConversationId, f.household.id, otherMemberId]);
  const messageId = '00000000-0000-7000-8000-000000000991';
  const sameConversationMessageId = '00000000-0000-7000-8000-000000000992';
  await context!.query(`INSERT INTO messages (id,household_id,conversation_id,sequence_no,role,content_type,original_text,assistant_status,assistant_visible)
    VALUES ($1,$2,$3,1,'assistant','text','约束测试','draft',true)`, [messageId, f.household.id, otherConversationId]);
  await context!.query(`INSERT INTO messages (id,household_id,conversation_id,sequence_no,role,content_type,original_text,assistant_status,assistant_visible)
    VALUES ($1,$2,$3,99,'assistant','text','约束测试','draft',true)`, [sameConversationMessageId, f.household.id, run.conversationId]);
  const insert = (conversationId: string, targetMessageId: string, processingVersion: string) => context!.query(`INSERT INTO reply_streams
    (id,household_id,member_id,conversation_id,run_id,message_id,processing_version,rendered_text_sha256,status,chunk_count)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'started',1)`, [randomUUID(), f.household.id, f.operator.id, conversationId, f.submitted.run.id, targetMessageId, processingVersion, createHash('sha256').update('约束测试').digest('hex')]);
  await expect(insert(otherConversationId, messageId, run.processingVersion)).rejects.toMatchObject({ code: '23503' });
  await expect(insert(run.conversationId, sameConversationMessageId, (BigInt(run.processingVersion) + 1n).toString())).rejects.toMatchObject({ code: '23503' });
});

test('real Coordinator emits every public run transition with monotonic versions shared by HTTP recovery', async () => {
  const f = await fixture('public-run-sequence');
  const identity = { householdId: f.household.id, memberId: f.operator.id };
  const initial = await db().queries.run(identity, f.submitted.run.id);
  await new AgentRunCoordinator({ store: db().agentRuns, model: { async invoke() { return valid(); } } }).execute(f.household.id, f.submitted.run.id);
  const result = await db().memberEvents.replay(identity, { limit: 100 });
  if (result.kind !== 'events') throw new Error('unexpected resync');
  const events = result.events.filter(event => event.eventType === 'agent_run_progress');
  expect(events.map(event => event.payload.status)).toEqual(['queued', 'preparing_inputs', 'assembling_context', 'calling_model', 'composing_response', 'completed']);
  expect(events.map(event => event.entityVersion)).toEqual(['1', '2', '3', '4', '5', '6']);
  const final = await db().queries.run(identity, f.submitted.run.id);
  expect(final).toMatchObject({ status: 'completed', entityVersion: '6', processingVersion: initial.processingVersion });
  let applied = { status: final.status, entityVersion: final.entityVersion };
  for (const event of [...events].reverse()) if (BigInt(event.entityVersion) > BigInt(applied.entityVersion)) applied = { status: event.payload.status, entityVersion: event.entityVersion };
  expect(applied).toEqual({ status: 'completed', entityVersion: '6' });
});

test('superseded HTTP run preserves its processing version and matches its latest SSE entity version', async () => {
  const f = await fixture('superseded-version');
  let run = await db().agentRuns.load(f.household.id, f.submitted.run.id);
  for (const status of ['preparing_inputs', 'assembling_context', 'calling_model'] as const) { await db().agentRuns.transition(run, status, 'test'); run = { ...run, status }; }
  await createReliableMessageIngress(db().messageStore).submit({ householdId: f.household.id, operatorMemberId: f.operator.id, sessionId: f.session.id }, { schemaVersion: 1, clientMessageKey: 'replacement-version', text: '补充' });
  const identity = { householdId: f.household.id, memberId: f.operator.id };
  const result = await db().memberEvents.replay(identity, { limit: 100 });
  if (result.kind !== 'events') throw new Error('unexpected resync');
  const event = result.events.find(event => event.eventType === 'agent_run_progress' && event.payload.runId === run.runId && event.payload.status === 'superseded');
  expect(event).toMatchObject({ entityVersion: '5' });
  expect(await db().queries.run(identity, run.runId)).toMatchObject({ status: 'superseded', processingVersion: '1', entityVersion: '5' });
});

test('run transition and its public version roll back when its event append fails', async () => {
  const f = await fixture('transition-rollback');
  const run = await db().agentRuns.load(f.household.id, f.submitted.run.id);
  await context!.query(`CREATE FUNCTION reject_run_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='agent_run_progress' AND NEW.payload_json->>'status'='preparing_inputs' THEN RAISE EXCEPTION 'synthetic run event failure'; END IF; RETURN NEW; END $$`);
  await context!.query('CREATE TRIGGER reject_run_event BEFORE INSERT ON member_events FOR EACH ROW EXECUTE FUNCTION reject_run_event()');
  try { await expect(db().agentRuns.transition(run, 'preparing_inputs', 'test')).rejects.toThrow('synthetic run event failure'); }
  finally { await context!.query('DROP TRIGGER reject_run_event ON member_events'); await context!.query('DROP FUNCTION reject_run_event()'); }
  expect(await db().queries.run({ householdId: f.household.id, memberId: f.operator.id }, run.runId)).toMatchObject({ status: 'queued', entityVersion: '1' });
  expect((await context!.query('SELECT to_status FROM agent_run_transitions WHERE run_id=$1', [run.runId])).rows).toEqual([{ to_status: 'queued' }]);
});

test('reply completion carries canonical bounded text cards and complete state matching HTTP and the stored hash', async () => {
  const f = await fixture('canonical');
  await new AgentRunCoordinator({ store: db().agentRuns, model: { async invoke() { return valid(); } } }).execute(f.household.id, f.submitted.run.id);
  const completed = (await replyEvents(f.household.id, f.operator.id)).find(event => event.eventType === 'reply_completed');
  const message = (await db().queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 })).items[0]!;
  if (message.content.kind !== 'text') throw new Error('expected text');
  expect(completed?.payload).toEqual({ runId: f.submitted.run.id, streamId: expect.any(String), messageId: message.id, text: message.content.text, textSha256: createHash('sha256').update(message.content.text).digest('hex'), cards: [], assistantState: 'complete' });
  expect(message).toMatchObject({ cards: [], assistantState: 'complete' });
});

test.each(['cancel', 'save-failure', 'reclaim-conflict'] as const)('Coordinator terminates an already published reply on %s', async cause => {
  const f = await fixture(`terminal-${cause}`), controller = new AbortController();
  const store = db().agentRuns;
  if (cause === 'reclaim-conflict') {
    let run = await store.load(f.household.id, f.submitted.run.id);
    for (const status of ['preparing_inputs', 'assembling_context', 'calling_model', 'composing_response'] as const) { await store.transition(run, status, 'test'); run = { ...run, status }; }
    await store.publishValidatedReply(run, valid('崩溃前已发布'));
  }
  if (cause === 'save-failure') {
    await context!.query(`CREATE FUNCTION reject_complete_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='reply_completed' THEN RAISE EXCEPTION 'synthetic save failure'; END IF; RETURN NEW; END $$`);
    await context!.query('CREATE TRIGGER reject_complete_event BEFORE INSERT ON member_events FOR EACH ROW EXECUTE FUNCTION reject_complete_event()');
  }
  const coordinator = new AgentRunCoordinator({ store: { ...store, async publishValidatedReply(...args) { const result = await store.publishValidatedReply(...args); if (cause === 'cancel') controller.abort(); return result; } }, model: { async invoke() { return valid('本次合法回复'); } } });
  let result;
  try { result = await coordinator.execute(f.household.id, f.submitted.run.id, { signal: controller.signal, finalAttempt: true }); }
  finally { if (cause === 'save-failure') { await context!.query('DROP TRIGGER reject_complete_event ON member_events'); await context!.query('DROP FUNCTION reject_complete_event()'); } }
  expect(result).toEqual({ status: cause === 'cancel' ? 'cancelled' : 'failed_terminal' });
  const events = await replyEvents(f.household.id, f.operator.id);
  expect(events.map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk', 'reply_superseded']);
  expect(events.at(-1)).toMatchObject({ entityVersion: '3', payload: { reason: cause === 'cancel' ? 'run_cancelled' : 'run_failed' } });
  const message = (await db().queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 })).items[0]!;
  expect(message.assistantState).toBe('superseded');
  expect((await context!.query('SELECT status FROM reply_streams WHERE run_id=$1', [f.submitted.run.id])).rows).toEqual([{ status: 'superseded' }]);
  if (cause === 'reclaim-conflict') expect(message.content).toEqual({ kind: 'text', text: '崩溃前已发布' });
});

test.each(['save-failure', 'reclaimed-model-failure'] as const)('a published reply cannot remain streaming on retryable %s even with retries remaining', async cause => {
  const f = await fixture(`retry-${cause}`), store = db().agentRuns;
  if (cause === 'reclaimed-model-failure') {
    let run = await store.load(f.household.id, f.submitted.run.id);
    for (const status of ['preparing_inputs', 'assembling_context', 'calling_model', 'composing_response'] as const) { await store.transition(run, status, 'test'); run = { ...run, status }; }
    await store.publishValidatedReply(run, valid('崩溃前已发布'));
  }
  if (cause === 'save-failure') {
    await context!.query(`CREATE FUNCTION reject_retry_complete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='reply_completed' THEN RAISE EXCEPTION 'synthetic retry save failure'; END IF; RETURN NEW; END $$`);
    await context!.query('CREATE TRIGGER reject_retry_complete BEFORE INSERT ON member_events FOR EACH ROW EXECUTE FUNCTION reject_retry_complete()');
  }
  const coordinator = new AgentRunCoordinator({ store, model: { async invoke() { if (cause === 'reclaimed-model-failure') throw new Error('synthetic model failure'); return valid(); } } });
  try { expect(await coordinator.execute(f.household.id, f.submitted.run.id)).toEqual({ status: 'failed_terminal' }); }
  finally { if (cause === 'save-failure') { await context!.query('DROP TRIGGER reject_retry_complete ON member_events'); await context!.query('DROP FUNCTION reject_retry_complete()'); } }
  expect((await replyEvents(f.household.id, f.operator.id)).map(event => event.eventType)).toEqual(['reply_started', 'reply_chunk', 'reply_superseded']);
  expect((await db().queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 })).items[0]!.assistantState).toBe('superseded');
});
