import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { parseOrThrow, ScaleSessionSchema, ScaleSnapshotSchema } from '@home-health/contracts';
import { createDatabase, type Database } from '@home-health/infrastructure';
import {
  closeTestDatabase, createFictionalHousehold, createTestDatabase, createTestSession,
  migrateTestDatabase, resetTestDatabase, type TestDatabaseContext,
} from '@home-health/test-support';
import { buildServer } from '../../src';

const origin = 'https://health.invalid';
const base = '/api/v1/scale';
const token = 'a'.repeat(64);
const device = { authorization: 'Bearer ' + token };
let raw: TestDatabaseContext;
let db: Database;
let app: ReturnType<typeof buildServer>;
let family: Awaited<ReturnType<typeof createFictionalHousehold>>;

beforeAll(async () => {
  raw = await createTestDatabase();
  await migrateTestDatabase(raw);
});
beforeEach(async () => {
  await resetTestDatabase(raw);
  db = createDatabase(process.env.TEST_DATABASE_URL!);
  family = await createFictionalHousehold(db);
  await db.repositories.conversations.create(family.household.id, { ownerMemberId: family.operator.id });
  app = buildServer({
    authStore: db.auth, allowedOrigins: [origin], rotationSecret: 'fictional-rotation-secret-at-least-32-bytes',
    sessionTtlSeconds: 7776000, rotationWindowSeconds: 604800, rotationOverlapSeconds: 300,
    previewRateLimitPerMinute: 30, redeemRateLimitPerMinute: 10,
    scale: { store: db.scale, householdId: family.household.id, token },
  });
});
afterEach(async () => { await app?.close(); await db?.close(); });
afterAll(async () => {
  if (raw) { await resetTestDatabase(raw); await closeTestDatabase(raw); }
});

function success(response: LightMyRequestResponse) {
  expect(response.statusCode, response.body).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  return response.json();
}
const post = (path: string, payload: object, headers: Record<string, string>) =>
  app.inject({ method: 'POST', url: base + path, payload, headers });
const poll = async () => success(await post('/device/poll', {}, device));
const report = (requestId: string, grams?: number) => post('/device/report', grams === undefined
  ? { requestId, status: 'connected' } : { requestId, status: 'completed', grams }, device);

async function phone(memberId = family.operator.id, householdId = family.household.id) {
  const { cookie, csrf, sessionId } = await createTestSession(db, householdId, memberId);
  const headers = { cookie, origin, 'x-csrf-token': csrf };
  const get = () => app.inject({ method: 'GET', url: base, headers });
  return {
    headers, get, sessionId,
    snapshot: async () => parseOrThrow(ScaleSnapshotSchema, success(await get()).data),
    start: (requestId: string, subjectId = memberId) => post('/start', { requestId, subjectId }, headers),
    cancel: (requestId: string) => post('/cancel', { requestId }, headers),
  };
}
async function connected() {
  const user = await phone();
  const requestId = randomUUID();
  expect(await poll()).toEqual({ requestId: null, remainingMs: 0 });
  success(await user.start(requestId, family.subject.id));
  expect(await poll()).toMatchObject({ requestId });
  expect(success(await report(requestId))).toEqual({ ok: true });
  return { user, requestId };
}
async function expectNoRecord() {
  expect((await db.repositories.healthEvents.listIncludingHistory(family.household.id)).items).toEqual([]);
  expect((await db.repositories.messages.listIncludingHistory(family.household.id)).items).toEqual([]);
}

test('设备令牌与登录会话不能互换，手机写操作检查来源、CSRF 和操作者', async () => {
  const user = await phone();
  const request = { requestId: randomUUID(), subjectId: family.operator.id };
  expect((await app.inject({ method: 'GET', url: base, headers: device })).statusCode).toBe(401);
  for (const headers of [user.headers, { authorization: 'Bearer ' + 'b'.repeat(64) }]) {
    expect((await post('/device/poll', {}, headers)).statusCode).toBe(401);
    expect((await post('/device/report', { requestId: request.requestId, status: 'connected' }, headers)).statusCode).toBe(401);
  }
  expect(await user.snapshot()).toMatchObject({ online: false, session: null });
  expect((await user.start(request.requestId)).statusCode).toBe(503);
  await poll();
  for (const invalid of [{ origin: 'https://other.invalid' }, { 'x-csrf-token': 'wrong' }]) {
    const headers = { ...user.headers, ...invalid };
    expect((await post('/start', request, headers)).statusCode).toBe(403);
    expect((await post('/cancel', { requestId: request.requestId }, headers)).statusCode).toBe(403);
  }
  expect((await post('/start', { ...request, operatorId: family.subject.id }, user.headers)).statusCode).toBe(400);
  expect((await user.start(family.operator.id)).statusCode).toBe(400);
  expect((await user.snapshot()).session).toBeNull();
});

test('只列出本家庭有效成员，拒绝给停用成员和其他家庭的成员称重', async () => {
  const user = await phone();
  const foreign = await createFictionalHousehold(db);
  const outsider = await phone(foreign.operator.id, foreign.household.id);
  await db.repositories.members.update(family.household.id, family.subject.id, { status: 'inactive' });
  await poll();
  const view = await user.snapshot();
  expect(view.members).toEqual([{ id: family.operator.id, name: family.operator.displayName }]);
  expect((await outsider.get()).statusCode).toBe(403);
  for (const id of [family.subject.id, foreign.subject.id]) {
    expect((await user.start(randomUUID(), id)).statusCode).toBe(403);
  }
  expect((await poll()).requestId).toBeNull();
});

test('代托管成员称重时重试开始不延长期限，并发上报只写入一次，设备只能看到请求号和剩余时间', async () => {
  const user = await phone();
  const requestId = randomUUID(), subjectId = family.subject.id;
  await poll();
  const view = await user.snapshot();
  expect(view).toMatchObject({ online: true, operatorId: family.operator.id, session: null });
  expect(view.members).toContainEqual({ id: subjectId, name: family.subject.displayName });
  const start = async () => parseOrThrow(ScaleSessionSchema, success(await user.start(requestId, subjectId)).data);
  const deadline = async () => (await raw.query('SELECT expires_at FROM scale_sessions WHERE request_id=$1', [requestId])).rows;
  const first = await start();
  expect(first).toMatchObject({ requestId, subjectId, status: 'waiting', grams: null });
  expect(first.remainingMs).toBeGreaterThan(0);
  const expires = await deadline();
  expect(await start()).toMatchObject({ requestId, subjectId, status: 'waiting' });
  expect((await user.start(requestId, family.operator.id)).statusCode).toBe(409);
  const command = await poll();
  expect(command).toEqual({ requestId, remainingMs: expect.any(Number) });
  expect(command.remainingMs).toBeGreaterThan(0);
  expect(command.remainingMs).toBeLessThanOrEqual(60_000);
  expect(success(await report(requestId))).toEqual({ ok: true });
  expect((await user.snapshot()).session).toMatchObject({ requestId, status: 'connected' });
  const secondPhone = await phone();
  expect((await secondPhone.snapshot()).session).toBeNull();
  expect((await secondPhone.cancel(requestId)).statusCode).toBe(404);
  expect(await deadline()).toEqual(expires);
  const replies = await Promise.all([report(requestId, 28_650), report(requestId, 28_650)]);
  for (const reply of replies) expect(success(reply)).toEqual({ ok: true });
  expect((await report(requestId, 29_000)).statusCode).toBe(409);
  expect((await user.snapshot()).session).toEqual({ requestId, subjectId, status: 'completed', remainingMs: 0, grams: 28_650 });
  expect(await poll()).toEqual({ requestId: null, remainingMs: 0 });
  const events = (await db.repositories.healthEvents.listIncludingHistory(family.household.id)).items;
  expect(events).toMatchObject([{
    recordedByMemberId: family.operator.id, eventKind: 'measurement', confirmationStatus: 'effective',
    eventDataJson: { metric: 'weight', value: 28.65, unit: 'kg', device: 'Welland FG2508WB' },
  }]);
  expect((await db.repositories.healthEventMembers.listIncludingHistory(family.household.id)).items)
    .toMatchObject([{ healthEventId: events[0]!.id, memberId: subjectId, relationKind: 'subject' }]);
  expect((await db.repositories.messages.listIncludingHistory(family.household.id)).items).toHaveLength(1);
});

test('两人同时开始只有一个请求成功，另一人看不到也不能取消，取消后的旧读数不影响下一轮', async () => {
  const other = await db.repositories.members.create(family.household.id, {
    memberKind: 'login_capable', role: 'member', displayName: '虚构家人', preferredName: '虚构家人', status: 'active',
  });
  await db.repositories.conversations.create(family.household.id, { ownerMemberId: other.id });
  const one = await phone(), two = await phone(other.id);
  await poll();
  const ids = [randomUUID(), randomUUID()] as const;
  const results = await Promise.all([one.start(ids[0]), two.start(ids[1])]);
  expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
  const [owner, stranger, id] = results[0].statusCode === 200
    ? [one, two, ids[0]] as const : [two, one, ids[1]] as const;
  expect((await stranger.snapshot()).session).toBeNull();
  expect((await stranger.cancel(id)).statusCode).toBe(404);
  expect((await poll()).requestId).toBe(id);
  expect(success(await owner.cancel(id)).data).toMatchObject({ requestId: id, status: 'cancelled', grams: null });
  const retry = randomUUID();
  success(await stranger.start(retry));
  expect((await report(id, 66_500)).statusCode).toBe(410);
  expect((await poll()).requestId).toBe(retry);
  await expectNoRecord();
});

test('过期和未知请求均拒收，原用户可用新请求重试', async () => {
  const { user, requestId } = await connected();
  await raw.query("UPDATE scale_sessions SET started_at=now()-interval '61 seconds', expires_at=now()-interval '1 second' WHERE request_id=$1", [requestId]);
  expect((await report(requestId, 27_500)).statusCode).toBe(410);
  expect((await user.snapshot()).session).toMatchObject({ requestId, status: 'expired', remainingMs: 0, grams: null });
  expect((await report(randomUUID(), 27_500)).statusCode).toBe(410);
  await expectNoRecord();
  const retry = randomUUID();
  success(await user.start(retry));
  expect((await poll()).requestId).toBe(retry);
  success(await report(retry));
  success(await report(retry, 63_500));
  const completed = { requestId: retry, status: 'completed', subjectId: family.operator.id, grams: 63_500, remainingMs: 0 };
  expect(success(await user.start(retry)).data).toEqual(completed);
  expect((await user.snapshot()).session).toEqual(completed);
  expect((await db.repositories.healthEventMembers.listIncludingHistory(family.household.id)).items)
    .toMatchObject([{ memberId: family.operator.id }]);
});

test('设备上报接口拒绝越界和非整数读数，也不接受指定测量人或附加历史标记', async () => {
  const { user, requestId } = await connected();
  const data = { requestId, status: 'completed', grams: 30_500 };
  for (const extra of [
    { grams: 4999 }, { grams: 180_001 }, { grams: 32_000.5 }, { grams: '30500' },
    { subjectId: family.operator.id }, { historical: true },
  ]) {
    expect((await post('/device/report', { ...data, ...extra }, device)).statusCode).toBe(400);
  }
  expect((await user.snapshot()).session).toMatchObject({ requestId, status: 'connected', grams: null });
  await expectNoRecord();
});

test.each(['退出登录', '停用测量人'] as const)('连接后%s，再收到稳定读数也不入档', async reason => {
  const { user, requestId } = await connected();
  if (reason === '退出登录') {
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: user.headers });
    expect(logout.statusCode).toBe(204);
    expect((await user.get()).statusCode).toBe(401);
  } else {
    await db.repositories.members.update(family.household.id, family.subject.id, { status: 'inactive' });
  }
  expect((await report(requestId, 30_500)).statusCode).toBe(410);
  expect((await poll()).requestId).toBeNull();
  await expectNoRecord();
});

test('手机请求迟到时只保留剩余窗口，手机时钟偏快也不能超过 60 秒', async () => {
  const user = await phone();
  await poll();
  const start = (requestId: string, deadlineMs: number) =>
    post('/start', { requestId, subjectId: family.operator.id, deadlineMs }, user.headers);
  expect((await start(randomUUID(), Date.now() - 1000)).statusCode).toBe(409);
  expect((await poll()).requestId).toBeNull();
  const id = randomUUID();
  const remaining = success(await start(id, Date.now() + 20_000)).data.remainingMs;
  expect(remaining).toBeGreaterThan(0);
  expect(remaining).toBeLessThanOrEqual(20_000);
  success(await user.cancel(id));
  const next = randomUUID();
  success(await start(next, Date.now() + 120_000));
  const { rows } = await raw.query(
    "SELECT expires_at <= started_at + interval '60 seconds' AS bounded FROM scale_sessions WHERE request_id=$1", [next]);
  expect(rows).toEqual([{ bounded: true }]);
});

test.each(['取消', '退出登录'] as const)('称重途中会话自动续期后%s，旧请求不再入档', async action => {
  const { user, requestId } = await connected();
  await raw.query("UPDATE device_sessions SET expires_at=now()+interval '2 days' WHERE id=$1", [user.sessionId]);
  const renewed = action === '取消' ? await user.get()
    : await app.inject({ method: 'GET', url: '/api/v1/session', headers: user.headers });
  success(renewed);
  expect(renewed.headers['set-cookie']).toEqual(expect.stringContaining('hh_session='));
  const cookie = String(renewed.headers['set-cookie']).split(';')[0]!;
  expect(cookie).not.toBe(user.headers.cookie);
  const headers = { cookie, origin, 'x-csrf-token': String(renewed.headers['x-csrf-token']) };
  if (action === '取消') {
    const refreshed = await app.inject({ method: 'GET', url: base, headers });
    expect(success(refreshed).data.session).toMatchObject({ requestId, status: 'connected' });
    expect(success(await post('/cancel', { requestId }, headers)).data).toMatchObject({ requestId, status: 'cancelled' });
  } else {
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers });
    expect(logout.statusCode).toBe(204);
  }
  expect((await report(requestId, 29_500)).statusCode).toBe(410);
  await expectNoRecord();
});
