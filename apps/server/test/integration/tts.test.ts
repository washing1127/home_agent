import Fastify from 'fastify';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { SafeError } from '@home-health/contracts';
import { closeTestDatabase, createFictionalHousehold, createTestSession, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { createInvitationService } from '../../src';
import { registerTtsRoutes } from '../../src/modules/tts/routes';
import { createTtsTaskHandler } from '../../src/modules/tasks/tts-handler';
import { installHttpSecurity } from '../../src/bootstrap/http-security';

let context: TestDatabaseContext;
let database: Database;
const origin = 'https://health.invalid';

beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(async () => { await resetTestDatabase(context); });
afterAll(async () => { await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });

async function fixture() {
  const { household, operator } = await createFictionalHousehold(database);
  const conversation = await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const messageId = newDatabaseId();
  const text = '这是一条完整且可朗读的虚构回复。';
  await context.query(`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,content_type,original_text,assistant_status,assistant_visible) VALUES($1,$2,$3,1,'assistant','text',$4,'complete',true)`, [messageId, household.id, conversation.id, text]);
  const session=await createTestSession(database,household.id,operator.id,'虚构 TTS 设备');
  const authService = createInvitationService({ store: database.auth, rotationSecret: 'fictional-rotation-secret-at-least-32-bytes', sessionTtlMs: 86_400_000, rotationWindowMs: 3_600_000, rotationOverlapMs: 300_000, lastSeenThrottleMs: 300_000 });
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  installHttpSecurity(app);
  registerTtsRoutes(app, { store: database.tts, authService, allowedOrigins: [origin], rateLimitPerMinute: 20, voice: 'family-default', format: 'audio/mpeg', voiceConfigVersion: 'voice-v1', providerServiceVersion: 'fake-tts-v1' });
  return { app, household, operator, messageId, text, cookie:session.cookie, csrf:session.csrf };
}

test('authenticated TTS request queues identifiers only and worker reads canonical text', async () => {
  const f = await fixture();
  const requested = await f.app.inject({ method: 'POST', url: `/api/v1/messages/${f.messageId}/tts`, headers: { origin, cookie: f.cookie, 'x-csrf-token': f.csrf }, payload: { clientActionKey: 'play-1' } });
  expect(requested.statusCode).toBe(202);
  const task = (await context.query<{payload_json: Record<string, unknown>}>('SELECT payload_json FROM task_records WHERE target_id=$1', [f.messageId])).rows[0]!;
  const taskPayload=task.payload_json.payload as Record<string,unknown>;
  expect(taskPayload).toEqual(expect.objectContaining({ messageId: f.messageId, finalTextSha256: createHash('sha256').update(f.text).digest('hex') }));
  expect(JSON.stringify(task.payload_json)).not.toContain(f.text);

  const seen: string[] = [];
  const handler = createTtsTaskHandler(database.tts, { async synthesize(input) { seen.push(input.text); return { audio: Buffer.from('fictional-audio'), mimeType: 'audio/mpeg' }; } });
  const outcome=await handler.execute(taskPayload, { householdId: f.household.id, taskRecordId: requested.json().data.taskId, signal: new AbortController().signal });
  expect(outcome).toMatchObject({status:'succeeded'});
  expect(seen).toEqual([f.text]);
  const audio = await f.app.inject({ method: 'GET', url: `/api/v1/messages/${f.messageId}/tts/audio`, headers: { cookie: f.cookie } });
  expect(audio.statusCode).toBe(200);
  expect(audio.rawPayload).toEqual(Buffer.from('fictional-audio'));
  await f.app.close();
});

test('停用成员后既有会话立即不能请求或读取TTS',async()=>{const f=await fixture();await context.query("UPDATE members SET role='admin' WHERE id=$1",[f.operator.id]);await database.adminOperations.execute(f.household.id,f.operator.id,'members:deactivate',{member:f.operator.id,reason:'场景37停用'},'scenario-37-tts','场景37停用');expect((await f.app.inject({method:'POST',url:`/api/v1/messages/${f.messageId}/tts`,headers:{origin,cookie:f.cookie,'x-csrf-token':f.csrf},payload:{clientActionKey:'disabled'}})).statusCode).toBe(401);expect((await f.app.inject({method:'GET',url:`/api/v1/messages/${f.messageId}/tts/audio`,headers:{cookie:f.cookie}})).statusCode).toBe(401);await f.app.close();});

test('draft, hidden, superseded and changed assistant replies cannot expose audio', async () => {
  for (const state of [{status:'draft',visible:true},{status:'complete',visible:false},{status:'superseded',visible:true}] as const) {
    const f = await fixture();
    await context.query('UPDATE messages SET assistant_status=$2,assistant_visible=$3 WHERE id=$1', [f.messageId, state.status, state.visible]);
    const response = await f.app.inject({ method: 'POST', url: `/api/v1/messages/${f.messageId}/tts`, headers: { origin, cookie: f.cookie, 'x-csrf-token': f.csrf }, payload: { clientActionKey: `state-${state.status}` } });
    expect(response.statusCode).toBe(409);
    await f.app.close();
  }
  const f = await fixture();
  const request = await f.app.inject({ method:'POST',url:`/api/v1/messages/${f.messageId}/tts`,headers:{origin,cookie:f.cookie,'x-csrf-token':f.csrf},payload:{clientActionKey:'changed'} });
  const payload=(await context.query<{payload_json:{payload:Record<string,unknown>}}>('SELECT payload_json FROM task_records WHERE target_id=$1',[f.messageId])).rows[0]!.payload_json.payload;
  const handler=createTtsTaskHandler(database.tts,{async synthesize(){return{audio:Buffer.from('old'),mimeType:'audio/mpeg'}}});
  await handler.execute(payload,{householdId:f.household.id,taskRecordId:request.json().data.taskId,signal:new AbortController().signal});
  await context.query("UPDATE messages SET assistant_status='superseded' WHERE id=$1",[f.messageId]);
  expect((await f.app.inject({method:'GET',url:`/api/v1/messages/${f.messageId}/tts/audio`,headers:{cookie:f.cookie}})).statusCode).toBe(409);
  await f.app.close();
});

test('terminal synthesis failure marks the cache failed instead of leaving it pending',async()=>{const f=await fixture();const request=await f.app.inject({method:'POST',url:`/api/v1/messages/${f.messageId}/tts`,headers:{origin,cookie:f.cookie,'x-csrf-token':f.csrf},payload:{clientActionKey:'terminal-failure'}});const payload=(await context.query<{payload_json:{payload:Record<string,unknown>}}>('SELECT payload_json FROM task_records WHERE target_id=$1',[f.messageId])).rows[0]!.payload_json.payload;const handler=createTtsTaskHandler(database.tts,{async synthesize(){throw new Error('fictional terminal adapter failure')}});expect(await handler.execute(payload,{householdId:f.household.id,taskRecordId:request.json().data.taskId,signal:new AbortController().signal})).toMatchObject({status:'failed_terminal'});expect((await context.query<{status:string}>('SELECT status FROM tts_caches WHERE message_id=$1',[f.messageId])).rows[0]?.status).toBe('failed');const repeated=await f.app.inject({method:'POST',url:`/api/v1/messages/${f.messageId}/tts`,headers:{origin,cookie:f.cookie,'x-csrf-token':f.csrf},payload:{clientActionKey:'terminal-failure-retry'}});expect(repeated.json().data).toMatchObject({status:'failed',taskId:null});await f.app.close();});

test('retryable synthesis failure on the final attempt marks the cache failed',async()=>{const f=await fixture();const request=await f.app.inject({method:'POST',url:`/api/v1/messages/${f.messageId}/tts`,headers:{origin,cookie:f.cookie,'x-csrf-token':f.csrf},payload:{clientActionKey:'retry-exhausted'}});const payload=(await context.query<{payload_json:{payload:Record<string,unknown>}}>('SELECT payload_json FROM task_records WHERE target_id=$1',[f.messageId])).rows[0]!.payload_json.payload;const handler=createTtsTaskHandler(database.tts,{async synthesize(){throw new SafeError({code:'TTS_TEMPORARY',category:'provider',retryable:true,userMessage:'暂时不可用'});}});expect(await handler.execute(payload,{householdId:f.household.id,taskRecordId:request.json().data.taskId,attempt:3,signal:new AbortController().signal})).toMatchObject({status:'failed_terminal'});expect((await context.query<{status:string}>('SELECT status FROM tts_caches WHERE message_id=$1',[f.messageId])).rows[0]?.status).toBe('failed');expect((await context.query<{original_text:string;assistant_status:string}>('SELECT original_text,assistant_status FROM messages WHERE id=$1',[f.messageId])).rows[0]).toEqual({original_text:f.text,assistant_status:'complete'});await f.app.close();});
