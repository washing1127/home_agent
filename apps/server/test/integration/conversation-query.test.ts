import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createHmac } from 'node:crypto';
import { parseOrThrow, AgentRunViewSchema, CurrentConversationStateSchema, CurrentConversationViewSchema, MessageViewSchema } from '@home-health/contracts';
import { createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestSession, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { buildServer } from '../../src';

let context: TestDatabaseContext;
let database: Database;
const origin = 'https://health.invalid';
const queryCursorSecret = 'fictional-query-cursor-root-secret-at-least-32-bytes';
const serverOptions = () => ({
  authStore: database.auth,
  rotationSecret: 'fictional-rotation-secret-at-least-32-bytes',
  allowedOrigins: [origin],
  sessionTtlSeconds: 7_776_000,
  rotationWindowSeconds: 604_800,
  rotationOverlapSeconds: 300,
  previewRateLimitPerMinute: 30,
  redeemRateLimitPerMinute: 10,
  queryStore: database.queries,
  messageStore: database.messageStore,
});

beforeAll(async () => {
  context = await createTestDatabase();
  await migrateTestDatabase(context);
  database = createDatabase(process.env.TEST_DATABASE_URL!, { queryCursorSecret });
});
beforeEach(async () => { if (context) await resetTestDatabase(context); });
afterAll(async () => {
  if (database) await database.close();
  if (context) { await resetTestDatabase(context); await closeTestDatabase(context); }
});

async function login(label: string) {
  const { household, operator } = await createFictionalHousehold(database);
  const conversation = await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const session=await createTestSession(database,household.id,operator.id,label);
  const app = buildServer(serverOptions());
  return { app, household, operator, conversation, cookie: session.cookie, csrf: session.csrf, sessionId: session.sessionId };
}

async function insertMessage(input: { householdId: string; conversationId: string; sequence: number; role: 'user' | 'assistant'; text: string | null; assistantStatus?: 'draft' | 'complete' | 'superseded' | 'failed' | null; assistantVisible?: boolean }) {
  const id = newDatabaseId();
  await context.query(
    `INSERT INTO messages (id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text,reply_to_message_id,assistant_status,assistant_visible,submitted_via_session_id,client_message_key)
     VALUES ($1,$2,$3,$4,$5,CASE WHEN $5='user' THEN (SELECT owner_member_id FROM conversations WHERE id=$3) ELSE NULL END,'text',$6,NULL,$7,$8,NULL,NULL)`,
    [id, input.householdId, input.conversationId, input.sequence, input.role, input.text, input.assistantStatus ?? null, input.assistantVisible ?? false],
  );
  return id;
}

test('current conversation and state are selected only from the trusted session and expose bounded safe views', async () => {
  const a = await login('member-a');
  const b = await login('member-b');
  const messageId = await insertMessage({ householdId: a.household.id, conversationId: a.conversation.id, sequence: 1, role: 'user', text: '虚构消息' });
  const runId = newDatabaseId();
  await context.query(`UPDATE conversations SET next_sequence=2, processing_version=1 WHERE id=$1`, [a.conversation.id]);
  await context.query(
    `INSERT INTO agent_runs (id,household_id,conversation_id,trigger_message_id,processing_version,status,progress_summary_json,error_category)
     VALUES ($1,$2,$3,$4,1,'calling_model',$5::jsonb,'provider-secret')`,
    [runId, a.household.id, a.conversation.id, messageId, JSON.stringify({ prompt: '不得返回的内部提示', receipts: [], providerRaw: 'secret' })],
  );
  await database.memberEvents.append({ householdId: a.household.id, memberId: a.operator.id }, { eventType: 'agent_run_progress', conversationId: a.conversation.id, entityVersion: '1', payload: { runId, status: 'calling_model' } });

  const current = await a.app.inject({ method: 'GET', url: '/api/v1/conversations/current', headers: { cookie: a.cookie } });
  expect(current.statusCode).toBe(200);
  expect(parseOrThrow(CurrentConversationViewSchema, current.json().data)).toMatchObject({ id: a.conversation.id, latestSequenceNo: '1', processingVersion: '1', eventWatermark: '1' });
  expect(current.body).not.toContain('不得返回的内部提示');

  const state = await a.app.inject({ method: 'GET', url: '/api/v1/conversations/current/state', headers: { cookie: a.cookie } });
  expect(state.statusCode).toBe(200);
  const view = parseOrThrow(CurrentConversationStateSchema, state.json().data);
  expect(view.activeRuns).toEqual([expect.objectContaining({ id: runId, status: 'calling_model', userMessageKey: 'analyzing' })]);
  expect(state.body).not.toContain('provider-secret');
  expect(state.body).not.toContain('providerRaw');

  const other = await b.app.inject({ method: 'GET', url: `/api/v1/agent-runs/${runId}`, headers: { cookie: b.cookie } });
  expect(other.statusCode).toBe(404);
  expect(other.body).not.toContain(runId);
  await a.app.close();
  await b.app.close();
});

test('message history uses a bounded signed cursor bound to the trusted household member and conversation', async () => {
  const a = await login('cursor-a');
  const b = await login('cursor-b');
  for (let sequence = 1; sequence <= 4; sequence += 1) await insertMessage({ householdId: a.household.id, conversationId: a.conversation.id, sequence, role: 'user', text: `虚构消息${sequence}` });
  await context.query(`UPDATE conversations SET next_sequence=5 WHERE id=$1`, [a.conversation.id]);
  const first = await a.app.inject({ method: 'GET', url: '/api/v1/conversations/current/messages?limit=2', headers: { cookie: a.cookie } });
  expect(first.statusCode).toBe(200);
  expect(first.json().data.items.map((item: { sequenceNo: string }) => item.sequenceNo)).toEqual(['4', '3']);
  expect(first.json().data.hasMore).toBe(true);
  const cursor = first.json().data.nextCursor as string;
  expect(cursor).not.toMatch(/^[0-9]+$/);
  expect(cursor).not.toContain(a.household.id);
  expect(cursor).not.toContain(a.operator.id);

  const second = await a.app.inject({ method: 'GET', url: `/api/v1/conversations/current/messages?limit=2&cursor=${encodeURIComponent(cursor)}`, headers: { cookie: a.cookie } });
  expect(second.statusCode).toBe(200);
  expect(second.json().data.items.map((item: { sequenceNo: string }) => item.sequenceNo)).toEqual(['2', '1']);
  for (const item of second.json().data.items) parseOrThrow(MessageViewSchema, item);

  const tampered = `${cursor.slice(0, -1)}${cursor.endsWith('a') ? 'b' : 'a'}`;
  expect((await a.app.inject({ method: 'GET', url: `/api/v1/conversations/current/messages?cursor=${encodeURIComponent(tampered)}`, headers: { cookie: a.cookie } })).statusCode).toBe(400);
  expect((await b.app.inject({ method: 'GET', url: `/api/v1/conversations/current/messages?cursor=${encodeURIComponent(cursor)}`, headers: { cookie: b.cookie } })).statusCode).toBe(400);
  for (const invalid of ['0', '101', '1.5', 'abc']) {
    expect((await a.app.inject({ method: 'GET', url: `/api/v1/conversations/current/messages?limit=${invalid}`, headers: { cookie: a.cookie } })).statusCode).toBe(400);
  }
  await a.app.close();
  await b.app.close();
});

test('message history requires durable visibility evidence for superseded text', async () => {
  const fixture = await login('history');
  await insertMessage({ householdId: fixture.household.id, conversationId: fixture.conversation.id, sequence: 1, role: 'assistant', text: '内部草稿', assistantStatus: 'draft' });
  await insertMessage({ householdId: fixture.household.id, conversationId: fixture.conversation.id, sequence: 2, role: 'assistant', text: '未展示但非空的内部缓冲', assistantStatus: 'superseded', assistantVisible: false });
  const visibleId = await insertMessage({ householdId: fixture.household.id, conversationId: fixture.conversation.id, sequence: 3, role: 'assistant', text: '用户已经看见的片段', assistantStatus: 'superseded', assistantVisible: true });
  const completeId = await insertMessage({ householdId: fixture.household.id, conversationId: fixture.conversation.id, sequence: 4, role: 'assistant', text: '完整有效回复', assistantStatus: 'complete' });
  await context.query(`UPDATE conversations SET next_sequence=5 WHERE id=$1`, [fixture.conversation.id]);
  const response = await fixture.app.inject({ method: 'GET', url: '/api/v1/conversations/current/messages?limit=10', headers: { cookie: fixture.cookie } });
  expect(response.statusCode).toBe(200);
  expect(response.json().data.items).toEqual([expect.objectContaining({ id: completeId, assistantState: 'complete' }), expect.objectContaining({ id: visibleId, assistantState: 'superseded', content: { kind: 'text', text: '用户已经看见的片段' } })]);
  expect(response.body).not.toContain('内部草稿');
  expect(response.body).not.toContain('未展示但非空的内部缓冲');
  await fixture.app.close();
});

test('assistant history reconstructs real confirmation and memory cards from the completed run',async()=>{
  const f=await login('real-cards'),trigger=await insertMessage({householdId:f.household.id,conversationId:f.conversation.id,sequence:1,role:'user',text:'请记住虚构体重'}),assistant=await insertMessage({householdId:f.household.id,conversationId:f.conversation.id,sequence:2,role:'assistant',text:'已经处理',assistantStatus:'complete',assistantVisible:true}),runId=newDatabaseId(),memoryId=newDatabaseId(),versionId=newDatabaseId(),confirmationId=newDatabaseId();
  await context.transaction(async tx=>{await tx.query('SET CONSTRAINTS ALL DEFERRED');await tx.query('UPDATE messages SET reply_to_message_id=$1 WHERE id=$2',[trigger,assistant]);await tx.query(`INSERT INTO memories(id,household_id,primary_member_id,memory_type,current_version_id,status) VALUES($1,$2,$3,'health_fact',$4,'active')`,[memoryId,f.household.id,f.operator.id,versionId]);await tx.query(`INSERT INTO memory_versions(id,household_id,memory_id,version_no,schema_version,content_json,normalized_text,recorded_by_member_id,statement_kind,confirmation_status) VALUES($1,$2,$3,1,1,'{"value":"70","unit":"kg"}','体重 70 kg',$4,'self_report','effective')`,[versionId,f.household.id,memoryId,f.operator.id]);await tx.query(`INSERT INTO confirmation_requests(id,household_id,conversation_id,operator_member_id,object_type,candidate_object_id,reason,schema_version,display_snapshot_json,status) VALUES($1,$2,$3,$4,'memory',$5,'critical_fact',1,$6::jsonb,'pending')`,[confirmationId,f.household.id,f.conversation.id,f.operator.id,memoryId,JSON.stringify({proposal:{action:'health_event.record',payload:{relatedMemberRefs:[f.operator.id],eventKind:'measurement',details:{value:72.3,unit:'kg'}}}})]);await tx.query(`INSERT INTO agent_runs(id,household_id,conversation_id,trigger_message_id,processing_version,status,progress_summary_json) VALUES($1,$2,$3,$4,1,'completed_needs_confirmation',$5::jsonb)`,[runId,f.household.id,f.conversation.id,trigger,JSON.stringify({receipts:[],objectBindings:{'object-memory':memoryId},confirmationBindings:{'confirmation-memory':confirmationId}})]);await tx.query('UPDATE conversations SET next_sequence=3,processing_version=1 WHERE id=$1',[f.conversation.id]);});
  const response=await f.app.inject({method:'GET',url:'/api/v1/conversations/current/messages?limit=10',headers:{cookie:f.cookie}});expect(response.statusCode).toBe(200);expect(response.json().data.items[0]).toMatchObject({id:assistant,runId,cards:[{kind:'confirmation',confirmation:{id:confirmationId,status:'pending',summary:'体重 72.3 公斤',about:f.operator.preferredName,editFields:[{key:'value',value:'72.3',minimum:0.1,maximum:1000,step:0.1,suffix:'公斤'}]}},{kind:'memory',memory:{id:memoryId,status:'active',summary:'体重 70 kg',about:f.operator.preferredName}}]});await f.app.close();
});

test('current state and event watermark come from one repeatable-read snapshot during a concurrent ingress commit', async () => {
  let paused!: () => void;
  let release!: () => void;
  const reached = new Promise<void>(resolve => { paused = resolve; });
  const continueRead = new Promise<void>(resolve => { release = resolve; });
  let once = false;
  const isolated = createDatabase(process.env.TEST_DATABASE_URL!, { queryCursorSecret, queryHooks: { async afterConversationRead() { if (once) return; once = true; paused(); await continueRead; } } });
  const fixture = await login('snapshot');
  const app = buildServer({ ...serverOptions(), queryStore: isolated.queries });
  const pending = app.inject({ method: 'GET', url: '/api/v1/conversations/current/state', headers: { cookie: fixture.cookie } });
  await reached;
  await database.messageStore.submit({ householdId: fixture.household.id, operatorMemberId: fixture.operator.id, sessionId: (await context.query<{ id: string }>('SELECT id FROM device_sessions WHERE household_id=$1', [fixture.household.id])).rows[0]!.id }, { clientMessageKey: 'snapshot-message', text: '并发提交' });
  release();
  const response = await pending;
  expect(response.statusCode).toBe(200);
  expect(response.json().data.conversation).toMatchObject({ latestSequenceNo: '0', processingVersion: '0', eventWatermark: '0' });
  expect(response.json().data.activeRuns).toEqual([]);
  await app.close(); await fixture.app.close(); await isolated.close();
});

test('state prioritizes newest unfinished attachments and excludes completed history beyond the cap', async () => {
  const fixture = await login('attachment-state');
  const messageId = await insertMessage({ householdId: fixture.household.id, conversationId: fixture.conversation.id, sequence: 1, role: 'user', text: '附件消息' });
  await context.query('UPDATE conversations SET next_sequence=2 WHERE id=$1', [fixture.conversation.id]);
  for (let index = 0; index < 130; index += 1) {
    const blobId = newDatabaseId(), attachmentId = newDatabaseId(), derivativeId = newDatabaseId();
    await context.query(`INSERT INTO attachment_blobs(id,household_id,content_hash,byte_size,detected_media_type,storage_backend,storage_key,storage_status,created_at) VALUES($1,$2,$3,1,'text/plain','local',$4,'available',now()-($5||' seconds')::interval)`, [blobId, fixture.household.id, index.toString(16).padStart(64, '0'), `state/${index}`, 200-index]);
    await context.query(`INSERT INTO attachments(id,household_id,message_id,blob_id,uploaded_by_member_id,original_filename,upload_status,created_at) VALUES($1,$2,$3,$4,$5,$6,'uploaded',now()-($7||' seconds')::interval)`, [attachmentId, fixture.household.id, messageId, blobId, fixture.operator.id, `file-${index}.txt`, 200-index]);
    await context.query(`INSERT INTO attachment_derivatives(id,household_id,attachment_id,derivative_type,schema_version,status,processor_version,processing_version,fingerprint,part_no) VALUES($1,$2,$3,'document',1,$4,'v1',1,$5,1)`, [derivativeId, fixture.household.id, attachmentId, index === 129 ? 'running' : index === 0 ? 'completed' : 'pending', index.toString(16).padStart(64, 'f')]);
  }
  const response = await fixture.app.inject({ method: 'GET', url: '/api/v1/conversations/current/state', headers: { cookie: fixture.cookie } });
  expect(response.statusCode).toBe(200);
  const names = response.json().data.attachments.map((item: { fileName: string }) => item.fileName);
  expect(names).toHaveLength(128);
  expect(names[0]).toBe('file-129.txt');
  expect(names).not.toContain('file-0.txt');
  await fixture.app.close();
});

test('HTTP query boundaries reject unknown fields, malformed run ids and extra signed cursor properties', async () => {
  const fixture = await login('strict-http');
  expect((await fixture.app.inject({ method: 'GET', url: '/api/v1/conversations/current?householdId=forged', headers: { cookie: fixture.cookie } })).statusCode).toBe(400);
  expect((await fixture.app.inject({ method: 'GET', url: '/api/v1/conversations/current/messages?limit=10&unknown=x', headers: { cookie: fixture.cookie } })).statusCode).toBe(400);
  expect((await fixture.app.inject({ method: 'GET', url: '/api/v1/conversations/current/state?unknown=x', headers: { cookie: fixture.cookie } })).statusCode).toBe(400);
  expect((await fixture.app.inject({ method: 'GET', url: '/api/v1/agent-runs/not-a-uuid', headers: { cookie: fixture.cookie } })).statusCode).toBe(400);
  const payload = { v: 1, householdId: fixture.household.id, memberId: fixture.operator.id, conversationId: fixture.conversation.id, beforeSequence: '1', extra: 'forged' };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const key = createHmac('sha256', queryCursorSecret).update('home-health/query-cursor/v1').digest();
  const cursor = `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
  expect((await fixture.app.inject({ method: 'GET', url: `/api/v1/conversations/current/messages?cursor=${encodeURIComponent(cursor)}`, headers: { cookie: fixture.cookie } })).statusCode).toBe(400);
  await fixture.app.close();
});

test('member event append failure rolls back the entire message ingress transaction', async () => {
  const fixture = await login('event-rollback');
  const session = (await context.query<{ id: string }>('SELECT id FROM device_sessions WHERE household_id=$1', [fixture.household.id])).rows[0]!;
  await context.query(`CREATE FUNCTION reject_task2_member_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic member event failure'; END $$`);
  await context.query(`CREATE TRIGGER reject_task2_member_event BEFORE INSERT ON member_events FOR EACH ROW EXECUTE FUNCTION reject_task2_member_event()`);
  try {
    await expect(database.messageStore.submit({ householdId: fixture.household.id, operatorMemberId: fixture.operator.id, sessionId: session.id }, { clientMessageKey: 'rollback', text: '必须回滚' })).rejects.toThrow(/synthetic member event failure/);
  } finally {
    await context.query('DROP TRIGGER IF EXISTS reject_task2_member_event ON member_events');
    await context.query('DROP FUNCTION IF EXISTS reject_task2_member_event()');
  }
  expect((await context.query('SELECT id FROM messages WHERE household_id=$1', [fixture.household.id])).rows).toHaveLength(0);
  expect((await context.query('SELECT id FROM agent_runs WHERE household_id=$1', [fixture.household.id])).rows).toHaveLength(0);
  expect((await context.query("SELECT id FROM task_records WHERE household_id=$1 AND task_type='agent.run'", [fixture.household.id])).rows).toHaveLength(0);
  expect((await context.query("SELECT id FROM audit_events WHERE household_id=$1 AND operation_type='message.submit'", [fixture.household.id])).rows).toHaveLength(0);
  await fixture.app.close();
});

test('run view maps internal progress to a safe public status without raw prompt provider or tool details', async () => {
  const fixture = await login('run-view');
  const messageId = await insertMessage({ householdId: fixture.household.id, conversationId: fixture.conversation.id, sequence: 1, role: 'user', text: '虚构消息' });
  const runId = newDatabaseId();
  await context.query(`UPDATE conversations SET next_sequence=2, processing_version=7 WHERE id=$1`, [fixture.conversation.id]);
  await context.query(
    `INSERT INTO agent_runs (id,household_id,conversation_id,trigger_message_id,processing_version,status,progress_summary_json,error_category)
     VALUES ($1,$2,$3,$4,7,'failed_retryable',$5::jsonb,'provider')`,
    [runId, fixture.household.id, fixture.conversation.id, messageId, JSON.stringify({ prompt: 'hidden prompt', toolArguments: { secret: 'hidden' }, providerResponse: 'hidden raw' })],
  );
  const response = await fixture.app.inject({ method: 'GET', url: `/api/v1/agent-runs/${runId}`, headers: { cookie: fixture.cookie } });
  expect(response.statusCode).toBe(200);
  expect(parseOrThrow(AgentRunViewSchema, response.json().data)).toEqual({ id: runId, triggerMessageId: messageId, status: 'failed_retryable', processingVersion: '7', userMessageKey: 'retryable_failure', safeErrorCode: 'TEMPORARILY_UNAVAILABLE', entityVersion: '1' });
  expect(response.body).not.toContain('hidden');
  expect(response.body).not.toContain('providerResponse');
  await fixture.app.close();
});

test('message ingress appends message and run events atomically and idempotent replay does not duplicate them', async () => {
  const fixture = await login('ingress-events');
  const payload = { schemaVersion: 1, clientMessageKey: 'event-message', text: '虚构事件消息' };
  const csrfToken = (await fixture.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie: fixture.cookie } })).json().data.csrfToken as string;
  const first = await fixture.app.inject({ method: 'POST', url: '/api/v1/conversations/current/messages', headers: { cookie: fixture.cookie, origin, 'x-csrf-token': csrfToken }, payload });
  expect(first.statusCode).toBe(202);
  const replay = await fixture.app.inject({ method: 'POST', url: '/api/v1/conversations/current/messages', headers: { cookie: fixture.cookie, origin, 'x-csrf-token': csrfToken }, payload });
  expect(replay.statusCode).toBe(202);
  const second = await fixture.app.inject({ method: 'POST', url: '/api/v1/conversations/current/messages', headers: { cookie: fixture.cookie, origin, 'x-csrf-token': csrfToken }, payload: { ...payload, clientMessageKey: 'event-message-two' } });
  expect(second.statusCode).toBe(202);
  const events = await database.memberEvents.replay({ householdId: fixture.household.id, memberId: fixture.operator.id }, { limit: 100 });
  expect(events.kind).toBe('events');
  if (events.kind === 'events') {
    expect(events.events.map(event => event.eventType)).toEqual(['message_saved', 'agent_run_progress', 'message_saved', 'agent_run_progress', 'agent_run_progress']);
    expect(events.events.slice(2).map(event => event.eventType === 'agent_run_progress' ? event.payload.status : 'saved')).toEqual(['saved', 'superseded', 'queued']);
    expect(events.events.slice(2).map(event => event.entityVersion)).toEqual([undefined, '2', '1']);
  }
  await fixture.app.close();
});

test.each(['/api/v1/conversations/current', '/api/v1/conversations/current/messages', '/api/v1/conversations/current/state', '/api/v1/agent-runs/'])('near-expiry query %s returns a successor usable after the overlap closes', async route => {
  const f = await login(`rotation-${route.split('/').at(-1) || 'run'}`);
  const predecessorId = f.cookie.slice('hh_session='.length).split('.')[0]!;
  const submitted = await database.messageStore.submit({ householdId: f.household.id, operatorMemberId: f.operator.id, sessionId: predecessorId }, { clientMessageKey: 'rotation-query', text: '虚构问题' });
  await context.query("UPDATE device_sessions SET expires_at=now()+interval '1 hour' WHERE id=$1", [predecessorId]);
  const url = route.endsWith('/') ? `${route}${submitted.run.id}` : route;
  try {
    const response = await f.app.inject({ method: 'GET', url, headers: { cookie: f.cookie } });
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toEqual(expect.stringContaining('hh_session='));
    const successorCookie = String(response.headers['set-cookie']).split(';')[0]!;
    expect(successorCookie).not.toBe(f.cookie);
    await context.query("UPDATE device_sessions SET security_metadata_json=jsonb_set(security_metadata_json,'{overlapUntil}',to_jsonb((now()-interval '1 second')::text)) WHERE id=$1", [predecessorId]);
    expect((await f.app.inject({ method: 'GET', url, headers: { cookie: f.cookie } })).statusCode).toBe(401);
    const successor = await f.app.inject({ method: 'GET', url, headers: { cookie: successorCookie } });
    expect(successor.statusCode).toBe(200);
    expect(successor.headers['set-cookie']).toBeUndefined();
  } finally { await f.app.close(); }
});

test('attachment and confirmation HTTP views advance independent versions through existing persistence paths', async () => {
  const f = await login('mutable-views');
  const messageId = await insertMessage({ householdId: f.household.id, conversationId: f.conversation.id, sequence: 1, role: 'user', text: '虚构附件' });
  await context.query('UPDATE conversations SET next_sequence=2 WHERE id=$1', [f.conversation.id]);
  const r = database.repositories, blob = await r.attachmentBlobs.create(f.household.id, { contentHash: 'a'.repeat(64), byteSize: '1', detectedMediaType: 'application/pdf', storageBackend: 'local', storageKey: 'fictional', storageStatus: 'available' });
  const attachment = await r.attachments.create(f.household.id, { messageId, blobId: blob.id, uploadedByMemberId: f.operator.id, originalFilename: 'fictional.pdf', uploadStatus: 'uploaded' });
  const confirmation = await r.confirmationRequests.create(f.household.id, { conversationId: f.conversation.id, operatorMemberId: f.operator.id, objectType: 'health_event', candidateObjectId: newDatabaseId(), reason: 'critical_fact', schemaVersion: 1, displaySnapshotJson: { prompt: '确认虚构记录' }, status: 'pending' });
  try {
    const first = await database.queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 });
    expect(first.items[0]!.attachments[0]).toMatchObject({ entityVersion: '1', processingState: 'not_requested' });
    const derivative = await r.attachmentDerivatives.create(f.household.id, { attachmentId: attachment.id, derivativeType: 'document', schemaVersion: 1, status: 'running', textContent: '虚构转写：早餐八点吃了一碗粥。' });
    const second = await database.queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 });
    expect(second.items[0]!.attachments[0]).toMatchObject({ entityVersion: '2', processingState: 'processing' });
    await r.attachmentDerivatives.update(f.household.id, derivative.id, { status: 'failed' });
    const third = await database.queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 });
    expect(third.items[0]!.attachments[0]).toMatchObject({ entityVersion: '3', processingState: 'failed' });
    await r.attachmentDerivatives.update(f.household.id, derivative.id, { status: 'completed' });
    const completed = await database.queries.messages({ householdId: f.household.id, memberId: f.operator.id }, { limit: 10 });
    expect(completed.items[0]!.attachments[0]).toMatchObject({ processingState: 'completed', extractedText: '虚构转写：早餐八点吃了一碗粥。' });
    const state = await database.queries.state({ householdId: f.household.id, memberId: f.operator.id });
    expect(state.confirmations).toEqual([expect.objectContaining({ id: confirmation.id, entityVersion: '1' })]);
    await r.confirmationRequests.update(f.household.id, confirmation.id, { status: 'confirmed' });
    expect(await r.confirmationRequests.findByIdIncludingHistory(f.household.id, confirmation.id)).toMatchObject({ publicVersion: '2', status: 'confirmed' });
    await r.confirmationRequests.update(f.household.id, confirmation.id, { status: 'confirmed' });
    expect(await r.confirmationRequests.findByIdIncludingHistory(f.household.id, confirmation.id)).toMatchObject({ publicVersion: '2' });
  } finally { await f.app.close(); }
});

test('reply stream persistence metadata agrees with migrated column names nullability and defaults', async () => {
  const { tableMetadata } = await import('../../../../packages/infrastructure/src/database/metadata');
  const columns = await context.query<{ column_name: string; is_nullable: string; column_default: string | null }>("SELECT column_name,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='reply_streams'");
  const shape = Object.fromEntries(columns.rows.map(row => [row.column_name, { nullable: row.is_nullable === 'YES', default: row.column_default !== null }]));
  expect(Object.keys(tableMetadata.reply_streams).sort()).toEqual(Object.keys(shape).sort());
  for (const [column, definition] of Object.entries(tableMetadata.reply_streams)) expect(definition).toMatchObject(shape[column]!);
});

const searchPath = '/api/v1/conversations/current/messages/search';
const searchHeaders = (member:{cookie:string;csrf:string}) => ({cookie:member.cookie,origin,'x-csrf-token':member.csrf});
test('history search pages visible literal matches in the current conversation within a half-open local day',async()=>{
  const a=await login('查询者'), b=await login('不同家庭');
  const own = {householdId:a.household.id, conversationId:a.conversation.id};
  const from='2026-12-19T16:00:00.000Z', until='2026-12-20T16:00:00.000Z';
  const rows = [
    {role:'user', text:'饭后 10%_ABC', at:'2026-12-19T15:59:59.999Z'},
    {role:'user', text:'饭后 10%_ABC', at:from},
    {role:'user', text:'饭后 100ABC', at:from},
    {role:'assistant',text:'草稿 10%_ABC',assistantStatus:'draft',at:from},
    {role:'assistant',text:'不可见 10%_ABC',assistantStatus:'superseded',at:from},
    {role:'assistant',text:'完成 10%_abc',assistantStatus:'complete',at:'2026-12-20T15:59:59.999Z'},
    {role:'user',text:'饭后 10%_ABC',at:until},
  ] as const;
  for(const [index,row] of rows.entries()){
    const id = await insertMessage({...own,...row,sequence:index+1});
    await context.query('UPDATE messages SET created_at=$1 WHERE id=$2',[row.at,id]);
  }
  await context.query('UPDATE conversations SET next_sequence=8 WHERE id=$1',[a.conversation.id]);
  const member = await database.repositories.members.create(a.household.id, {displayName:'同一家人',preferredName:'家人',memberKind:'login_capable',role:'member',status:'active'});
  const other = await database.repositories.conversations.create(a.household.id,{ownerMemberId:member.id});
  const family = await createTestSession(database,a.household.id,member.id);
  await insertMessage({...own,conversationId:other.id,sequence:1,role:'user',text:'其他人 10%_ABC'});
  await context.query('UPDATE conversations SET next_sequence=2 WHERE id=$1',[other.id]);
  const search = (payload:Record<string,unknown>, who:{cookie:string;csrf:string}=a) =>
    a.app.inject({method:'POST',url:searchPath,headers:searchHeaders(who),payload});
  const input={query:' 10%_AbC ',from,until,limit:1};
  const first=await search(input);
  expect(first.statusCode).toBe(200);
  expect(first.json().data).toMatchObject({items:[{sequenceNo:'6'}],hasMore:true});
  expect(first.headers['cache-control']).toContain('no-store');
  const cursor=first.json().data.nextCursor as string;
  expect((await search({...input,cursor})).json().data).toMatchObject({items:[{sequenceNo:'2'}],hasMore:false});
  expect((await search(input)).json().data).toEqual(first.json().data);
  const dates=await search({from,until});
  expect(dates.json().data.items.map((m:{sequenceNo:string})=>m.sequenceNo)).toEqual(['6','3','2']);
  const text=await search({query:'10%_ABC'});
  expect(text.json().data.items.map((m:{sequenceNo:string})=>m.sequenceNo)).toEqual(['7','6','2','1']);
  for (const who of [family,b]) {
    expect((await search({...input,cursor},who)).statusCode).toBe(400);
    expect((await search({query:'饭后'},who)).json().data.items).toEqual([]);
  }
  expect((await search({query:'其他人'})).json().data.items).toEqual([]);
  await a.app.close(); await b.app.close();
});

test('history search requires a current session, CSRF and allowed origin and rejects malformed filters',async()=>{
  const fixture=await login('会话验证');
  const headers=searchHeaders(fixture);
  const request={method:'POST',url:searchPath,headers,payload:{query:'虚构'}} as const;
  expect((await fixture.app.inject({...request,headers:{}})).statusCode).toBe(401);
  expect((await fixture.app.inject({...request,headers:{...headers,origin:'https://other.invalid'}})).statusCode).toBe(403);
  expect((await fixture.app.inject({...request,headers:{...headers,'x-csrf-token':'wrong'}})).statusCode).toBe(403);
  expect((await fixture.app.inject({...request,url:searchPath+'?query=x'})).statusCode).toBe(400);
  for (const payload of [{}, {query:' '}, {query:'虚构',memberId:fixture.operator.id},
    {from:'2026-12-21T00:00:00Z',until:'2026-12-20T00:00:00Z'}]) {
    expect((await fixture.app.inject({...request,payload})).statusCode).toBe(400);
  }
  await context.query('UPDATE device_sessions SET revoked_at=now() WHERE id=$1',[fixture.sessionId]);
  expect((await fixture.app.inject(request)).statusCode).toBe(401);
  await fixture.app.close();
});

test('history search only matches displayed audio transcripts, not OCR, captions with hidden transcripts or other sessions',async()=>{
  const a=await login('语音历史'), b=await login('不同家庭语音');
  const add=async(fixture:typeof a,sequence:number,mediaType:string,derivative:string,text:string|null=null)=>{
    const householdId=fixture.household.id;
    const id=await insertMessage({householdId,conversationId:fixture.conversation.id,sequence,role:'user',text});
    const attachmentId=newDatabaseId(),blobId=newDatabaseId();
    await context.query(`INSERT INTO attachment_blobs(id,household_id,content_hash,byte_size,detected_media_type,storage_backend,storage_key,storage_status)
      VALUES($1,$2,$3,1,$4,'local',$5,'available')`,[blobId,householdId,sequence.toString().padStart(64,'0'),mediaType,'history/'+blobId]);
    await context.query(`INSERT INTO attachments(id,household_id,message_id,blob_id,uploaded_by_member_id,original_filename,upload_status)
      VALUES($1,$2,$3,$4,$5,'fictional-file','uploaded')`,[attachmentId,householdId,id,blobId,fixture.operator.id]);
    await context.query(`INSERT INTO attachment_derivatives(id,household_id,attachment_id,derivative_type,schema_version,text_content,status,processor_version,processing_version,fingerprint,part_no)
      VALUES($1,$2,$3,$4,1,'虚构转写','completed','v1',1,$5,1)`,[newDatabaseId(),householdId,attachmentId,derivative,'f'.repeat(64)]);
    await context.query('UPDATE conversations SET next_sequence=$1 WHERE id=$2',[sequence+1,fixture.conversation.id]);
    return id;
  };
  const shown=await add(a,1,'audio/webm','transcription');
  await add(a,2,'image/jpeg','ocr');
  await add(a,3,'audio/webm','transcription','有原文');
  await add(b,1,'audio/webm','transcription');
  const search=await a.app.inject({method:'POST',url:searchPath,headers:searchHeaders(a),payload:{query:'虚构转写'}});
  expect(search.statusCode).toBe(200);
  expect(search.json().data).toMatchObject({items:[{id:shown,attachments:[{extractedText:'虚构转写'}]}],hasMore:false});
  const outOfRange=await a.app.inject({method:'POST',url:searchPath,headers:searchHeaders(a),
    payload:{query:'虚构转写',from:'2000-01-01T00:00:00Z',until:'2000-01-02T00:00:00Z'}});
  expect(outOfRange.json().data.items).toEqual([]);
  await a.app.close(); await b.app.close();
});

const historyPath = '/api/v1/conversations/current/messages';
const favoritePath = historyPath + '/favorite';
const contextPath = historyPath + '/context';

test('favorites are idempotent across devices, searchable and paginated in message order, without changing old client responses', async () => {
  const f = await login('手机');
  const web = await createTestSession(database, f.household.id, f.operator.id, '网页');
  const own = { householdId: f.household.id, conversationId: f.conversation.id };
  const first = await insertMessage({...own, sequence:1, role:'assistant', text:'早餐建议', assistantStatus:'complete'});
  const second = await insertMessage({...own, sequence:2, role:'assistant', text:'午餐建议', assistantStatus:'complete'});
  const other = await insertMessage({...own, sequence:3, role:'assistant', text:'早餐建议二', assistantStatus:'complete'});
  await context.query('UPDATE messages SET created_at=$1 WHERE conversation_id=$2',['2026-12-20T08:00:00Z', own.conversationId]);
  await context.query('UPDATE conversations SET next_sequence=4 WHERE id=$1',[own.conversationId]);
  const save = (messageId:string, favorite:boolean) => f.app.inject({
    method:'POST', url:favoritePath, headers:searchHeaders(f), payload:{messageId,favorite},
  });
  const list = (filters:Record<string,unknown> = {}) => f.app.inject({
    method:'POST', url:searchPath, headers:searchHeaders(web), payload:{favoritesOnly:true,...filters},
  });
  const history = (query:string) => f.app.inject({method:'GET', url:historyPath+query, headers:{cookie:web.cookie}});
  try {
    for (const result of await Promise.all([save(second,true),save(second,true)])) {
      expect(result.statusCode).toBe(200);
      expect(result.json().data).toEqual({messageId:second,favorite:true});
      expect(result.headers['cache-control']).toContain('no-store');
    }
    expect((await save(first,true)).statusCode).toBe(200);
    expect((await history('')).body).not.toContain('"favorite"');
    expect((await history('?favorites=1')).json().data.items).toMatchObject([
      {id:other,favorite:false},{id:second,favorite:true},{id:first,favorite:true},
    ]);
    const page = (await list({limit:1})).json().data;
    expect(page).toMatchObject({items:[{id:second,favorite:true}],hasMore:true});
    expect((await list({cursor:page.nextCursor})).json().data).toMatchObject({items:[{id:first}],hasMore:false});
    const day = {from:'2026-12-19T16:00:00Z', until:'2026-12-20T16:00:00Z'};
    expect((await list({...day,query:'早餐'})).json().data.items).toMatchObject([{id:first}]);
    expect((await list({from:day.until,until:'2026-12-21T16:00:00Z'})).json().data.items).toEqual([]);
    for (const result of await Promise.all([save(first,false),save(first,false)])) {
      expect(result.json().data).toEqual({messageId:first,favorite:false});
    }
    expect((await list()).json().data.items).toMatchObject([{id:second}]);
    expect((await history('?favorites=1')).json().data.items[2]).toMatchObject({id:first,favorite:false,content:{text:'早餐建议'}});
  } finally { await f.app.close(); }
});

test('favorites and message context require authentication, origin and CSRF, reject other members and hidden messages', async () => {
  const a = await login('我的账号'), b = await login('其他家庭');
  const own = {householdId:a.household.id, conversationId:a.conversation.id};
  const member = await database.repositories.members.create(a.household.id, {
    displayName:'同一家人',preferredName:'家人',memberKind:'login_capable',role:'admin',status:'active',
  });
  const family = await createTestSession(database,a.household.id,member.id);
  const other = await database.repositories.conversations.create(a.household.id,{ownerMemberId:member.id});
  const messageId = await insertMessage({...own, sequence:1, role:'assistant',text:'私人回复', assistantStatus:'complete'});
  const draft = await insertMessage({...own, sequence:2, role:'assistant',text:'不可见草稿', assistantStatus:'draft'});
  const old = await insertMessage({...own, sequence:3, role:'assistant',text:'已停止', assistantStatus:'superseded',assistantVisible:true});
  const question = await insertMessage({...own, sequence:4, role:'user',text:'用户原文'});
  await context.query('UPDATE conversations SET next_sequence=5 WHERE id=$1',[own.conversationId]);
  const headers = searchHeaders(a);
  const save = {method:'POST',url:favoritePath,payload:{messageId,favorite:true},headers} as const;
  const locate = {method:'POST',url:contextPath,payload:{messageId,direction:'around'},headers} as const;
  try {
    expect((await a.app.inject(save)).statusCode).toBe(200);
    for (const request of [save,locate]) {
      expect((await a.app.inject({...request,headers:{}})).statusCode).toBe(401);
      expect((await a.app.inject({...request,headers:{...headers,origin:'https://other.invalid'}})).statusCode).toBe(403);
      expect((await a.app.inject({...request,headers:{...headers,'x-csrf-token':'wrong'}})).statusCode).toBe(403);
      expect((await a.app.inject({...request,payload:{...request.payload,memberId:a.operator.id}})).statusCode).toBe(400);
      expect((await a.app.inject({...request,payload:{...request.payload,messageId:draft}})).statusCode).toBe(404);
      for (const who of [family,b]) {
        const response = await a.app.inject({...request,headers:searchHeaders(who)});
        expect(response.statusCode).toBe(404);
        expect(response.body).not.toContain('私人回复');
      }
    }
    for (const id of [old,question]) {
      expect((await a.app.inject({...save,payload:{messageId:id,favorite:true}})).statusCode).toBe(404);
    }
    for (const who of [family,b]) {
      expect((await a.app.inject({...save,headers:searchHeaders(who),payload:{messageId,favorite:false}})).statusCode).toBe(404);
      const list = await a.app.inject({method:'POST',url:searchPath,headers:searchHeaders(who),payload:{favoritesOnly:true}});
      expect(list.json().data.items).toEqual([]);
    }
    const result = await a.app.inject(locate);
    expect(result.json().data.items).toMatchObject([{id:messageId,favorite:true},{id:old},{id:question}]);
    await expect(context.query('INSERT INTO message_favorites VALUES ($1,$2,$3,$4)',
      [a.household.id,member.id,a.conversation.id,messageId])).rejects.toMatchObject({code:'23503'});
    await expect(context.query('INSERT INTO message_favorites VALUES ($1,$2,$3,$4)',
      [a.household.id,member.id,other.id,messageId])).rejects.toMatchObject({code:'23503'});
    await context.query('UPDATE device_sessions SET revoked_at=now() WHERE id=$1',[a.sessionId]);
    for (const request of [save,locate]) expect((await a.app.inject(request)).statusCode).toBe(401);
  } finally { await a.app.close(); await b.app.close(); }
});

test('message context pages both ways in display order around the requested ID, skipping hidden drafts and preserving favorite state', async () => {
  const f = await login('定位原文');
  const own = {householdId:f.household.id, conversationId:f.conversation.id};
  const ids:string[] = [];
  for (let sequence = 1; sequence <= 65; sequence++) {
    const hidden = sequence===31 || sequence===35;
    const id = await insertMessage({...own, sequence, role:'assistant',text:'相同的文字',assistantStatus:hidden?'draft':'complete'});
    if (!hidden) ids.push(id);
  }
  await context.query('UPDATE conversations SET next_sequence=66 WHERE id=$1',[own.conversationId]);
  const anchor = ids[31]!;
  const headers = searchHeaders(f);
  async function page(messageId:string, direction:string, start:number, end:number, hasOlder:boolean, hasNewer:boolean) {
    const response = await f.app.inject({method:'POST',url:contextPath,headers,payload:{messageId,direction}});
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      items:ids.slice(start,end).map(id=>({id,favorite:id===anchor})), hasOlder, hasNewer,
    });
  }
  try {
    expect((await f.app.inject({method:'POST',url:favoritePath,headers,payload:{messageId:anchor,favorite:true}})).statusCode).toBe(200);
    await page(anchor,'around',21,42,true,true);
    await page(ids[21]!,'older',1,21,true,true);
    await page(ids[1]!,'older',0,1,false,true);
    await page(ids[41]!,'newer',42,62,true,true);
    await page(ids[61]!,'newer',62,63,true,false);
    await page(ids[0]!,'around',0,11,false,true);
    await page(ids[62]!,'around',52,63,true,false);
  } finally { await f.app.close(); }
});
