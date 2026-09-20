import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { buildServer, hashInvitationToken } from '../../src';

let context: TestDatabaseContext;
let database: Database;
const origin = 'https://health.invalid';
const baseOptions = () => ({ authStore: database.auth, rotationSecret: 'fictional-rotation-secret-at-least-32-bytes', allowedOrigins: [origin], sessionTtlSeconds: 7_776_000, rotationWindowSeconds: 604_800, rotationOverlapSeconds: 300, previewRateLimitPerMinute: 30, redeemRateLimitPerMinute: 10, queryStore: database.queries, eventStore: database.memberEvents, eventWakeups: database.memberEventWakeups, sseHeartbeatMs: 40, ssePollMs: 25, sseSessionRevalidateMs: 30, sseMaxConnectionsPerSession: 1 });
class Wakeups { listeners=new Set<()=>void>();subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}emit(){for(const listener of [...this.listeners])listener();}async close(){} }
const rawSse=(url:string,cookie:string)=>new Promise<IncomingMessage>((resolve,reject)=>{const request=httpRequest(url,{agent:false,headers:{origin,accept:'text/event-stream',cookie}},resolve);request.on('error',reject);request.end();});

beforeAll(async()=>{ context=await createTestDatabase(); await migrateTestDatabase(context); database=createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(()=>resetTestDatabase(context));
afterAll(async()=>{ await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });

async function login(eventWakeups=database.memberEventWakeups,eventStore=database.memberEvents,overrides:Record<string,unknown>={}) {
  const { household, operator } = await createFictionalHousehold(database);
  const token=`fictional-sse-${newDatabaseId()}`;
  await database.repositories.invitations.create(household.id,{memberId:operator.id,tokenHash:hashInvitationToken(token),expiresAt:new Date('2099-01-01'),usedAt:null,revokedAt:null,createdByMemberId:operator.id});
  const app=buildServer({...baseOptions(),eventWakeups,eventStore,...overrides}); await app.listen({host:'127.0.0.1',port:0});
  const address=app.server.address(); if(!address||typeof address==='string')throw new Error('missing address');
  const root=`http://127.0.0.1:${address.port}`;
  const redeemed=await fetch(`${root}/api/v1/invitations/${token}/redeem`,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,deviceLabel:'SSE设备'})});
  const cookie=redeemed.headers.get('set-cookie')!.split(';')[0]!;
  await redeemed.json();
  return {app,root,cookie,household,operator};
}

async function addDevice(fixture:Awaited<ReturnType<typeof login>>,label:string){
  const token=`fictional-sse-${newDatabaseId()}`;
  await database.repositories.invitations.create(fixture.household.id,{memberId:fixture.operator.id,tokenHash:hashInvitationToken(token),expiresAt:new Date('2099-01-01'),usedAt:null,revokedAt:null,createdByMemberId:fixture.operator.id});
  const redeemed=await fetch(`${fixture.root}/api/v1/invitations/${token}/redeem`,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,deviceLabel:label})});
  expect(redeemed.status).toBe(200);return redeemed.headers.get('set-cookie')!.split(';')[0]!;
}

async function readUntil(response:Response,match:(text:string)=>boolean,timeout=1500){
  const reader=response.body!.getReader();const decoder=new TextDecoder();let text='';const end=Date.now()+timeout;
  while(Date.now()<end){const result=await Promise.race([reader.read(),new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error(`timeout: ${text}`)),Math.max(1,end-Date.now()))) ]);if(result.done)break;text+=decoder.decode(result.value,{stream:true});if(match(text)){await reader.cancel();return text;}}
  throw new Error(`stream ended: ${text}`);
}

test('SSE rejects invalid handshake and replays only after an explicit cursor',async()=>{
  const f=await login();
  expect((await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream'}})).status).toBe(401);
  expect((await fetch(`${f.root}/api/v1/events`,{headers:{origin:'https://evil.invalid',accept:'text/event-stream',cookie:f.cookie}})).status).toBe(403);
  expect((await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'application/json',cookie:f.cookie}})).status).toBe(400);
  expect((await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream;q=bogus',cookie:f.cookie}})).status).toBe(400);
  expect((await fetch(`${f.root}/api/v1/events?lastEventId=1&lastEventId=1`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie}})).status).toBe(400);
  expect((await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':'1'.repeat(100)}})).status).toBe(400);
  const refused=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream;q=0',cookie:f.cookie}});const refusedStatus=refused.status;await refused.body?.cancel();expect(refusedStatus).toBe(400);
  const old=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}});
  const fresh=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie}});
  expect(fresh.headers.get('x-content-type-options')).toBe('nosniff');expect(fresh.headers.get('x-frame-options')).toBe('DENY');expect(fresh.headers.get('x-accel-buffering')).toBe('no');expect(fresh.headers.get('cache-control')).toContain('no-transform');
  const next=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'2',payload:{messageId:newDatabaseId()}});
  const live=await readUntil(fresh,text=>text.includes(`id: ${next.eventId}\n`)&&text.includes(': heartbeat\n\n'));
  expect(live).not.toContain(`id: ${old.eventId}\n`);
  const replay=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':old.eventId}});
  const body=await readUntil(replay,text=>text.includes(`id: ${next.eventId}\n`));
  expect(body).toContain('event: message_saved\n'); expect(body.match(new RegExp(`id: ${next.eventId}\\n`,'g'))).toHaveLength(1);
  await f.app.close();
},15_000);

test('polling recovers a lost wake-up, query is strict, and expired cursors resync then close',async()=>{
  const f=await login({subscribe:()=>()=>undefined,async close(){}});
  const initial=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}});
  expect((await fetch(`${f.root}/api/v1/events?unknown=x`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie}})).status).toBe(400);
  expect((await fetch(`${f.root}/api/v1/events?lastEventId=${initial.eventId}`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':'999'}})).status).toBe(400);
  const stream=await fetch(`${f.root}/api/v1/events?lastEventId=${initial.eventId}`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie}});
  const next=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'2',payload:{messageId:newDatabaseId()}});
  expect(await readUntil(stream,text=>text.includes(`id: ${next.eventId}\n`))).toContain('event: message_saved');
  const expired=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'3',payload:{messageId:newDatabaseId()},expiresAt:new Date('2020-01-01')});
  const resync=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':expired.eventId}});
  const text=await resync.text();expect(text).toContain('event: resync_required');expect(text).toContain('cursor_expired');expect(text).toContain(`id: ${BigInt(expired.eventId)+1n}\n`);expect(await database.memberEvents.watermark({householdId:f.household.id,memberId:f.operator.id})).toBe(next.eventId);
  await f.app.close();
});

test.each([false,true])('expired latest global event recovers through HTTP state and reconnect (older live event: %s)',async(keepOlderLiveEvent)=>{
  const f=await login({subscribe:()=>()=>undefined,async close(){}});
  const identity={householdId:f.household.id,memberId:f.operator.id};
  try{
    await database.repositories.conversations.create(f.household.id,{ownerMemberId:f.operator.id});
    const live=keepOlderLiveEvent?await database.memberEvents.append(identity,{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}}):undefined;
    const expectedWatermark=live?.eventId??'0';
    const expired=await database.memberEvents.append(identity,{eventType:'message_saved',entityVersion:'2',payload:{messageId:newDatabaseId()},expiresAt:new Date('2020-01-01')});
    const resync=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':expired.eventId}});
    const resyncText=await resync.text();
    expect(resyncText).toContain('event: resync_required');expect(resyncText).toContain('cursor_expired');
    expect.soft(resyncText).toContain(`"watermark":"${expectedWatermark}"`);
    const current=await fetch(`${f.root}/api/v1/conversations/current`,{headers:{cookie:f.cookie}});
    expect(current.status).toBe(200);expect.soft((await current.json()).data.eventWatermark).toBe(expectedWatermark);
    const state=await fetch(`${f.root}/api/v1/conversations/current/state`,{headers:{cookie:f.cookie}});
    expect(state.status).toBe(200);
    const recoveredWatermark=(await state.json()).data.conversation.eventWatermark as string;
    expect.soft(recoveredWatermark).toBe(expectedWatermark);
    const stream=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,...(recoveredWatermark==='0'?{}:{'last-event-id':recoveredWatermark})}});
    const next=await database.memberEvents.append(identity,{eventType:'message_saved',entityVersion:'3',payload:{messageId:newDatabaseId()}});
    const text=await readUntil(stream,text=>text.includes('event: resync_required')||text.includes(`id: ${next.eventId}\n`));
    expect.soft(text).not.toContain('event: resync_required');expect(text).toContain(`id: ${next.eventId}\n`);
  }finally{f.app.server.closeAllConnections();await f.app.close();}
});

test('connection cap and periodic authentication close revoked sessions safely',async()=>{
  const f=await login();
  const prior=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}});
  const first=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie}});
  expect((await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie}})).status).toBe(429);
  await context.query("UPDATE devices SET status='revoked',revoked_at=now() WHERE household_id=$1 AND member_id=$2",[f.household.id,f.operator.id]);
  const body=await readUntil(first,text=>text.includes('event: session_revoked'));
  expect(body).toContain('session_revoked');expect(body).toContain(`id: ${BigInt(prior.eventId)+1n}\n`); expect(body).not.toContain('虚构测试家庭');
  await f.app.close();
});

test('concurrent admission reserves one stable device slot before database reads',async()=>{
  const original=database.memberEvents.internalWatermark.bind(database.memberEvents);let reads=0;
  const delayed={...database.memberEvents,async internalWatermark(identity:Parameters<typeof original>[0]){reads++;await new Promise(resolve=>setTimeout(resolve,80));return original(identity);}};
  const f=await login(database.memberEventWakeups,delayed);
  const responses=await Promise.all([rawSse(`${f.root}/api/v1/events`,f.cookie),rawSse(`${f.root}/api/v1/events`,f.cookie)]);expect(responses.map(r=>r.statusCode).sort()).toEqual([200,429]);expect(reads).toBe(1);responses.forEach(response=>response.destroy());await new Promise(resolve=>setTimeout(resolve,50));const reusable=await rawSse(`${f.root}/api/v1/events`,f.cookie);expect(reusable.statusCode).toBe(200);reusable.destroy();f.app.server.closeAllConnections();f.app.server.unref();
},30_000);

test('duplicate wakeups do not duplicate events and authorized replay excludes another member',async()=>{
  const wakeups=new Wakeups(),f=await login(wakeups),foreign=await createFictionalHousehold(database);
  const first=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}});
  const stream=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':first.eventId}});
  const foreignMessage=newDatabaseId();await database.memberEvents.append({householdId:foreign.household.id,memberId:foreign.operator.id},{eventType:'message_saved',entityVersion:'1',payload:{messageId:foreignMessage}});
  const ownMessage=newDatabaseId(),own=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'2',payload:{messageId:ownMessage}});
  wakeups.emit();wakeups.emit();
  const body=await readUntil(stream,text=>text.includes(ownMessage)&&text.includes(': heartbeat\n\n'));
  expect(body.match(new RegExp(`id: ${own.eventId}\\n`,'g'))).toHaveLength(1);expect(body).not.toContain(foreignMessage);
  await f.app.close();
});

test('near-expiry SSE rotates the secure cookie and predecessor and successor share the device cap',async()=>{
  const f=await login();await context.query("UPDATE device_sessions SET expires_at=now()+interval '1 day' WHERE household_id=$1",[f.household.id]);
  const first=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie}}),setCookie=first.headers.get('set-cookie');expect(setCookie).toContain('HttpOnly; Secure; SameSite=Lax');const successor=setCookie!.split(';')[0]!;expect(successor).not.toBe(f.cookie);
  const limited=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:successor}});expect(limited.status).toBe(429);await limited.text();await first.body?.cancel();f.app.server.closeAllConnections();await f.app.close();
});

test('database failures are contained during initial and established replay',async()=>{
  const failingInitial={...database.memberEvents,async internalWatermark(){throw new Error('synthetic database outage');}},initial=await login(database.memberEventWakeups,failingInitial);expect((await fetch(`${initial.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:initial.cookie}})).status).toBe(503);await initial.app.close();
  const base=database.memberEvents,fixture=await login(database.memberEventWakeups,{...base,async replay(){throw new Error('synthetic replay outage');}}),seed=await base.append({householdId:fixture.household.id,memberId:fixture.operator.id},{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}});const stream=await fetch(`${fixture.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:fixture.cookie,'last-event-id':seed.eventId}});expect(stream.status).toBe(200);expect(await stream.text()).toBe('');await fixture.app.close();
});

test('real PostgreSQL LISTEN wakes a long-poll stream and database close terminates the listener',async()=>{
  const isolated=createDatabase(process.env.TEST_DATABASE_URL!),fixture=await login(isolated.memberEventWakeups,isolated.memberEvents,{ssePollMs:60_000}),identity={householdId:fixture.household.id,memberId:fixture.operator.id},first=await isolated.memberEvents.append(identity,{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}}),stream=await fetch(`${fixture.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:fixture.cookie,'last-event-id':first.eventId}});await new Promise(resolve=>setTimeout(resolve,100));const next=await isolated.memberEvents.append(identity,{eventType:'message_saved',entityVersion:'2',payload:{messageId:newDatabaseId()}});expect(await readUntil(stream,text=>text.includes(`id: ${next.eventId}\n`),1_500)).toContain('event: message_saved');fixture.app.server.closeAllConnections();await fixture.app.close();await isolated.close();
});

test('connection control events stay private while other devices continue receiving member events',async()=>{
  const f=await login(database.memberEventWakeups,database.memberEvents,{sseMaxConnectionsPerSession:2,ssePollMs:20,sseSessionRevalidateMs:20});
  await database.repositories.conversations.create(f.household.id,{ownerMemberId:f.operator.id});
  const deviceBCookie=await addDevice(f,'SSE设备B');
  const seed=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}});
  const healthyB=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:deviceBCookie,'last-event-id':seed.eventId}});

  const badA=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':'999999'}});
  const badAText=await badA.text();expect(badAText).toContain('event: resync_required');expect(badAText).toContain(`"watermark":"${seed.eventId}"`);
  const privateControlId=/id: ([0-9]+)\n/.exec(badAText)?.[1];expect(privateControlId).toBeTruthy();
  for(const cookie of [deviceBCookie,f.cookie]){
    const stolen=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie,'last-event-id':privateControlId!}});
    const later=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'2',payload:{messageId:newDatabaseId()}});
    const stolenText=await readUntil(stolen,text=>text.includes('event: resync_required')||text.includes(`id: ${later.eventId}\n`));
    expect(stolenText).toContain('event: resync_required');expect(stolenText).not.toContain(`id: ${later.eventId}\n`);
  }
  const afterBad=newDatabaseId();
  const businessAfterBad=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'2',payload:{messageId:afterBad}});
  const healthyAfterBad=await readUntil(healthyB,text=>text.includes(`id: ${businessAfterBad.eventId}\n`));
  expect(healthyAfterBad).not.toContain('event: resync_required');
  const state=await fetch(`${f.root}/api/v1/conversations/current/state`,{headers:{cookie:deviceBCookie}});expect(state.status).toBe(200);expect((await state.json()).data.conversation.eventWatermark).toBe(businessAfterBad.eventId);

  const freshA=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie}});
  const afterFresh=newDatabaseId();
  const businessAfterFresh=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'3',payload:{messageId:afterFresh}});
  const freshText=await readUntil(freshA,text=>text.includes(`id: ${businessAfterFresh.eventId}\n`));
  expect(freshText).not.toContain('event: resync_required');

  const deviceA=(await context.query<{id:string}>("SELECT id FROM devices WHERE household_id=$1 AND display_name='SSE设备'",[f.household.id])).rows[0]!;
  const revokedA=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':businessAfterFresh.eventId}});
  await context.query("UPDATE devices SET status='revoked',revoked_at=now() WHERE id=$1",[deviceA.id]);
  expect(await revokedA.text()).toContain('event: session_revoked');
  const afterRevocation=newDatabaseId();
  const businessAfterRevocation=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'4',payload:{messageId:afterRevocation}});
  const continuedB=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:deviceBCookie,'last-event-id':businessAfterBad.eventId}});
  const continuedText=await readUntil(continuedB,text=>text.includes(`id: ${businessAfterRevocation.eventId}\n`));
  expect(continuedText).not.toContain('event: session_revoked');

  for(let attempt=0;attempt<2;attempt++){
    const invalid=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:deviceBCookie,'last-event-id':'999999'}});
    expect(await invalid.text()).toContain('event: resync_required');
  }
  const finalId=newDatabaseId();
  const finalEvent=await database.memberEvents.append({householdId:f.household.id,memberId:f.operator.id},{eventType:'message_saved',entityVersion:'5',payload:{messageId:finalId}});
  const finalStream=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:deviceBCookie,'last-event-id':businessAfterRevocation.eventId}});
  const finalText=await readUntil(finalStream,text=>text.includes(`id: ${finalEvent.eventId}\n`));
  expect(finalText).not.toContain('event: resync_required');
  expect(finalText).not.toContain('event: session_revoked');
  await f.app.close();
},20_000);

test('expired and foreign-target rows advance the internal scan cursor without a busy replay loop',async()=>{
  const wakeups=new Wakeups();let replayCount=0;const wrapped={...database.memberEvents,async replay(...args:Parameters<typeof database.memberEvents.replay>){replayCount++;return database.memberEvents.replay(...args);}};
  const f=await login(wakeups,wrapped,{ssePollMs:60_000});const identity={householdId:f.household.id,memberId:f.operator.id};
  const seed=await database.memberEvents.append(identity,{eventType:'message_saved',entityVersion:'1',payload:{messageId:newDatabaseId()}});
  await database.memberEvents.append(identity,{eventType:'message_saved',entityVersion:'2',payload:{messageId:newDatabaseId()},expiresAt:new Date('2020-01-01')});
  const stream=await fetch(`${f.root}/api/v1/events`,{headers:{origin,accept:'text/event-stream',cookie:f.cookie,'last-event-id':seed.eventId}});
  await new Promise(resolve=>setTimeout(resolve,80));expect(replayCount).toBeLessThanOrEqual(2);
  const next=await database.memberEvents.append(identity,{eventType:'message_saved',entityVersion:'3',payload:{messageId:newDatabaseId()}});wakeups.emit();
  expect(await readUntil(stream,text=>text.includes(`id: ${next.eventId}\n`))).toContain('event: message_saved');
  expect(replayCount).toBeLessThanOrEqual(3);await f.app.close();
});

test('explicit zero cursor recovers an event committed between the zero HTTP snapshot and SSE handshake', async () => {
  const f = await login();
  await database.repositories.conversations.create(f.household.id, { ownerMemberId: f.operator.id });
  try {
    const snapshot = await fetch(`${f.root}/api/v1/conversations/current`, { headers: { cookie: f.cookie } });
    expect((await snapshot.json()).data.eventWatermark).toBe('0');
    const gap = await database.memberEvents.append({ householdId: f.household.id, memberId: f.operator.id }, { eventType: 'message_saved', payload: { messageId: newDatabaseId() } });
    const stream = await fetch(`${f.root}/api/v1/events`, { headers: { origin, accept: 'text/event-stream', cookie: f.cookie, 'last-event-id': '0' } });
    const status = stream.status;
    if (status !== 200) await stream.body?.cancel();
    expect(status).toBe(200);
    expect(await readUntil(stream, text => text.includes(`id: ${gap.eventId}\n`))).toContain('event: message_saved');
  } finally { await f.app.close(); }
});

test('app.close ends an active SSE response and removes its subscription without client cancellation', async () => {
  const wakeups = new Wakeups(), f = await login(wakeups);
  const response = await rawSse(`${f.root}/api/v1/events`, f.cookie);
  response.resume();
  expect(wakeups.listeners.size).toBe(1);
  let closed = false;
  const closing = f.app.close().then(() => { closed = true; });
  try {
    await Promise.race([closing, new Promise<void>(resolve => setTimeout(resolve, 500))]);
    expect(closed).toBe(true);
    expect(wakeups.listeners.size).toBe(0);
  } finally { response.destroy(); await closing; }
});
