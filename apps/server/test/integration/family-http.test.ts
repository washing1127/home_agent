import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { parseOrThrow, FamilyViewSchema } from '@home-health/contracts';
import { AvatarStorage, createDatabase, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { buildServer, hashPassword } from '../../src';

let context: TestDatabaseContext, db: Database, root: string, app: ReturnType<typeof buildServer>;
const origin = 'https://health.invalid';
const url = '/api/v1/family';
const image = Buffer.from('UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoIAAgAAUAmJaACdLoB+AADsAD+82mX/mwIGaH0wf+mkeNI8aR8poAA', 'base64');

beforeAll(async () => {
  context = await createTestDatabase();
  await migrateTestDatabase(context);
  db = createDatabase(process.env.TEST_DATABASE_URL!);
  root = await mkdtemp(join(tmpdir(), 'family-http-'));
});
beforeEach(async () => {
  await resetTestDatabase(context);
  app = buildServer({
    authStore: db.auth, familyStore: db.familyHttp, rotationSecret: 'fictional-rotation-secret-at-least-32-bytes',
    allowedOrigins: [origin], sessionTtlSeconds: 7776000, rotationWindowSeconds: 604800, rotationOverlapSeconds: 300,
    previewRateLimitPerMinute: 30, redeemRateLimitPerMinute: 10, uiPreferencesService: db.uiPreferences,
    uiPreferencesStore: db.uiPreferencesHttp, avatarStorage: new AvatarStorage(root),
  });
});
afterEach(async () => { await app.close(); });
afterAll(async () => {
  await db?.close();
  if (context) { await resetTestDatabase(context); await closeTestDatabase(context); }
  if (root) await rm(root, { recursive: true, force: true });
});

const login = (username: string) => app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { schemaVersion: 1, username } });
async function session(username: string) {
  const response = await login(username);
  expect(response.statusCode).toBe(200);
  const cookie = String(response.headers['set-cookie']).split(';')[0]!;
  const headers = { cookie, origin, 'x-csrf-token': String(response.json().data.csrfToken) };
  const getSession = () => app.inject({ method: 'GET', url: '/api/v1/session', headers });
  const get = () => app.inject({ method: 'GET', url, headers });
  const send = (action: object, expectedVersion: string, clientActionKey: string = randomUUID(), extra = {}) =>
    app.inject({ method: 'POST', url: url + '/actions', headers: { ...headers, ...extra },
      payload: { schemaVersion: 1, expectedVersion, clientActionKey, action } });
  const upload = (id: string, version: string, key: string, payload = image, extra = {}) =>
    app.inject({ method: 'POST', url: url + '/members/' + id + '/avatar', payload, headers: {
      ...headers, 'content-type': 'image/webp', 'x-expected-version': version, 'x-client-action-key': key, ...extra,
    } });
  return { getSession, get, send, upload, headers, features: response.json().data.features as string[] };
}
async function fixture() {
  const { householdId, memberId } = await db.auth.bootstrapAdmin({
    name: '林一', normalizedUsername: 'linone', passwordHash: await hashPassword('fictional-secret'), now: new Date(),
  });
  const f = await session('linone');
  const read = async () => parseOrThrow(FamilyViewSchema, (await f.get()).json().data);
  let current = await read();
  const apply = async (action: object) => {
    const response = await f.send(action, current.version);
    expect(response.statusCode, response.body).toBe(200);
    current = parseOrThrow(FamilyViewSchema, response.json().data);
    return current;
  };
  const add = async (displayName: string, username?: string) => {
    const view = await apply({ type: 'create', displayName, ...(username ? { kind: 'login_capable', username } : { kind: 'managed' }) });
    return view.members.find(m => m.displayName === displayName)!.id;
  };
  return { ...f, read, apply, add, memberId, householdId, view: () => current };
}
const create = { type: 'create', displayName: '林二', kind: 'managed' };
const profile = (memberId: string, displayName = '林三') => ({ type: 'profile', memberId, displayName, preferredName: null, sex: null, birthDate: null });
const parent = (subjectId: string, relativeId: string) => ({ subjectId, relativeId, kind: 'parent' });

test('only admins see the feature at login and refresh, write requests need origin, CSRF and strict schemas', async () => {
  const f = await fixture();
  expect(f.features).toContain('family_admin');
  expect((await f.getSession()).json().data.features).toContain('family_admin');
  expect(f.view().operatorId).toBe(f.memberId);
  expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
  const version = f.view().version;
  for (const extra of [{ origin: 'https://other.invalid' }, { 'x-csrf-token': 'wrong' }]) {
    expect((await f.send(create, version, randomUUID(), extra)).statusCode).toBe(403);
    expect((await f.upload(f.memberId, version, randomUUID(), image, extra)).statusCode).toBe(403);
  }
  for (const action of [{ ...create, role: 'admin' }, { ...profile(f.memberId), role: 'member' }, { ...create, username: 'evil' }]) {
    expect((await f.send(action, version)).json().error.code).toBe('VALIDATION_ERROR');
  }
  expect((await f.send({ type: 'status', memberId: f.memberId, status: 'inactive' }, version)).statusCode).toBe(403);
  const id = await f.add('林二', 'LinTwo');
  const user = await session('lintwo');
  expect(user.features).not.toContain('family_admin');
  expect((await user.getSession()).json().data.features).not.toContain('family_admin');
  expect((await user.get()).statusCode).toBe(403);
  expect((await user.send(create, f.view().version)).statusCode).toBe(403);
  expect((await user.upload(id, f.view().version, randomUUID())).statusCode).toBe(403);
});

test('concurrent retries create one member and one audit, stale forms cannot overwrite newer edits', async () => {
  const f = await fixture(), before = f.view().version, key = randomUUID();
  const pair = await Promise.all([f.send(create, before, key), f.send(create, before, key)]);
  expect(pair.map(r => r.statusCode)).toEqual([200, 200]);
  expect(pair[0]!.json().data).toEqual(pair[1]!.json().data);
  expect((await f.read()).members).toHaveLength(2);
  expect((await f.send({ ...create, displayName: '林三' }, before, key)).json().error.code).toBe('IDEMPOTENCY_CONFLICT');
  expect((await f.send(create, before)).json().error.code).toBe('STATE_CONFLICT');
  const audits = await db.adminOperations.read(f.householdId, 'audit:list', {});
  expect(audits.items).toHaveLength(1);
  const version = (await f.read()).version;
  const edits = await Promise.all(['青', '蓝'].map(displayName => f.send({ ...create, displayName }, version)));
  expect(edits.map(r => r.statusCode).sort()).toEqual([200, 409]);
  expect((await f.send(create, before, key)).json().data).toEqual(await f.read());
});

test('managed login, rename, profile, username collision rollback, deactivation revokes all sessions permanently', async () => {
  const f = await fixture(), memberId = await f.add('小林');
  const enable = { type: 'enable_login', memberId, username: 'linone' };
  const failure = await f.send(enable, f.view().version);
  expect(failure.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('用户名') });
  expect(await f.read()).toEqual(f.view());
  await f.apply({ ...enable, username: 'xiao' });
  await f.apply({ ...profile(memberId), username: 'NEWNAME', sex: 'female', birthDate: '2010-06-11' });
  expect(f.view().members.find(m => m.id === memberId)).toMatchObject({
    username: 'newname', displayName: '林三', preferredName: '林三', role: 'member', sex: 'female', birthDate: '2010-06-11',
  });
  expect((await login('xiao')).statusCode).toBe(401);
  const one = await session('newname'), two = await session('newname');
  const beforeStop = await db.auth.credentialSnapshot('newname');
  await f.apply({ type: 'status', memberId, status: 'inactive' });
  expect((await login('newname')).statusCode).toBe(401);
  await f.apply({ type: 'status', memberId, status: 'active' });
  expect((await db.auth.credentialSnapshot('newname'))?.authEpoch).not.toBe(beforeStop?.authEpoch);
  expect((await one.getSession()).statusCode).toBe(401);
  expect((await two.getSession()).statusCode).toBe(401);
  expect((await login('newname')).statusCode).toBe(200);
});

test('relationship replacement rolls back on failure, derived direction and personal aliases match chat', async () => {
  const f = await fixture(), a = f.memberId, b = await f.add('小林'), c = await f.add('小叶'), d = await f.add('小桃');
  await f.apply({ ...profile(a, '林一'), sex: 'male', birthDate: '1960-01-01' });
  await f.apply({ ...profile(b, '小林'), sex: 'female', birthDate: '1985-01-01' });
  await f.apply({ ...profile(c, '小叶'), sex: 'female', birthDate: '1988-01-01' });
  for (const relation of [parent(a,b), parent(a,c), parent(b,d)]) await f.apply({ type: 'add_relation', relation });
  expect(f.view().derived).toEqual(expect.arrayContaining([
    { subjectId: a, relativeId: d, label: '外公' }, { subjectId: b, relativeId: c, label: '姐姐' },
  ]));
  expect(f.view().derived).not.toContainEqual(expect.objectContaining({ subjectId: a, relativeId: b }));
  const replace = { type: 'replace_relation', previous: parent(b,d), relation: parent(b,a) };
  const key = randomUUID();
  expect((await f.send(replace, f.view().version, key)).json().error.code).toBe('VALIDATION_ERROR');
  expect(await f.read()).toEqual(f.view());
  const changed = await f.apply({ ...replace, relation: parent(c,d) });
  expect(changed.relationships).toContainEqual(parent(c,d));
  expect(changed.relationships).not.toContainEqual(parent(b,d));
  await f.apply({ type: 'remove_relation', relation: parent(c,d) });
  const spouse = { kind: 'spouse', subjectId: d, relativeId: b };
  await f.apply({ type: 'add_relation', relation: spouse });
  await f.apply({ type: 'remove_relation', relation: spouse });
  expect(f.view().relationships).toHaveLength(2);
  for (const speakerId of [a,b]) await f.apply({ type: 'add_alias', speakerId, targetId: d, alias: '老大' });
  await f.apply({ type: 'remove_alias', speakerId: a, targetId: d, alias: '老大' });
  expect(f.view().aliases).toEqual([{ speakerId: b, targetId: d, alias: '老大' }]);
});

test('other households are invisible and forbidden as subjects, relatives, alias targets and avatars', async () => {
  const f = await fixture();
  const home = await db.households.create({ name: '另一家庭', defaultTimezone: 'Asia/Shanghai', status: 'active' });
  const { id } = await db.repositories.members.create(home.id, {
    displayName: '其他成员', preferredName: '其他成员', memberKind: 'managed', role: 'member', status: 'active',
  });
  const before = f.view();
  expect(before.members).toHaveLength(1);
  for (const action of [profile(id), { type: 'enable_login', memberId: id, username: 'other' },
    { type: 'status', memberId: id, status: 'inactive' }, { type: 'add_relation', relation: parent(f.memberId,id) },
    { type: 'add_alias', speakerId: id, targetId: f.memberId, alias: '阿林' }]) {
    expect((await f.send(action, before.version)).json().error.code).toBe('FORBIDDEN');
  }
  expect((await f.upload(id, before.version, randomUUID())).statusCode).toBe(403);
  expect(await f.read()).toEqual(before);
});

test('WebP avatar supports all household members, retry after bad bytes and duplicate submission', async () => {
  const f = await fixture(), child = await f.add('小林'), adult = await f.add('阿叶','aye');
  let current = f.view();
  const user = await session('aye');
  for (const id of [f.memberId, child, adult]) {
    const key = randomUUID(), before = current.version;
    const failed = await f.upload(id, before, key, Buffer.from('bad webp'));
    expect(failed.json().error.code).toBe('VALIDATION_ERROR');
    expect(await f.read()).toEqual(current);
    const response = await f.upload(id, before, key);
    expect(response.statusCode, response.body).toBe(200);
    current = parseOrThrow(FamilyViewSchema, response.json().data);
    expect(current.version).not.toBe(before);
    expect((await f.upload(id, before, key)).json().data).toEqual(current);
    expect((await f.upload(id, before, key, Buffer.from('different'))).statusCode).toBe(409);
    expect((await f.upload(id, before, randomUUID())).json().error.code).toBe('STATE_CONFLICT');
    const avatar = current.members.find(m => m.id === id)!.avatarUrl!;
    expect(avatar).toMatch(/^\/api\/v1\/avatar-assets\//u);
    const download = await app.inject({ method: 'GET', url: avatar, headers: f.headers });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toContain('image/webp');
  }
  const prefs = await app.inject({ method: 'GET', url: '/api/v1/ui-preferences', headers: user.headers });
  expect(prefs.json().data.memberAvatar.contentUrl.split('?')[0]).toBe(current.members.find(m => m.id === adult)!.avatarUrl);
});

test('old clients and CLI writes invalidate stale forms, invalid profile changes roll back usernames', async () => {
  const f = await fixture(), memberId = await f.add('原名', 'oldname');
  for (const username of ['dev','a','wrong user']) {
    expect((await f.send({ ...profile(memberId), username }, f.view().version)).json().error.code).toBe('VALIDATION_ERROR');
  }
  const action = { ...profile(memberId), username: 'changed', birthDate: '2025-02-29' };
  expect((await f.send(action, f.view().version)).json().error.code).toBe('VALIDATION_ERROR');
  expect(await f.read()).toEqual(f.view());
  await db.adminOperations.execute(f.householdId, f.memberId, 'members:profile', { member: memberId, 'preferred-name': '小桃' }, 'profile-change', '虚构资料');
  expect((await f.send(profile(memberId), f.view().version)).json().error.code).toBe('STATE_CONFLICT');
  expect((await f.read()).members.find(m => m.id === memberId)?.preferredName).toBe('小桃');
});

test('self-service and admin avatars invalidate each other’s old forms', async () => {
  const f = await fixture(), memberId = await f.add('阿叶', 'aye'), user = await session('aye');
  const before = f.view().version;
  const own = (version: string) => app.inject({ method: 'POST', url: '/api/v1/avatars/self', payload: image,
    headers: { ...user.headers, 'content-type': 'image/webp', 'x-avatar-expected-version': version } });
  const saved = await own('1');
  expect(saved.statusCode).toBe(201);
  expect((await f.upload(memberId, before, randomUUID())).statusCode).toBe(409);
  const current = await f.read();
  const admin = await f.upload(memberId, current.version, randomUUID());
  expect(admin.statusCode).toBe(200);
  expect((await own(String(saved.json().data.version))).statusCode).toBe(409);
});

test('local HTTP from username login to creating and signing in as an ordinary member', async () => {
  await db.auth.bootstrapAdmin({ name: '林一', normalizedUsername: 'linone', passwordHash: await hashPassword('fictional-secret'), now: new Date() });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const signIn = async (username: string) => fetch(base + '/api/v1/auth/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ schemaVersion: 1, username }),
  });
  const admin = await signIn('linone');
  const cookie = admin.headers.getSetCookie()[0]!.split(';')[0]!;
  const csrf = (await admin.json()).data.csrfToken;
  const response = await fetch(base + url, { headers: { cookie } });
  const view = parseOrThrow(FamilyViewSchema, (await response.json()).data);
  const result = await fetch(base + url + '/actions', {
    method: 'POST', headers: { cookie, origin, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ schemaVersion: 1, expectedVersion: view.version, clientActionKey: randomUUID(),
      action: { type: 'create', displayName: '林二', kind: 'login_capable', username: 'lintwo' } }),
  });
  expect(parseOrThrow(FamilyViewSchema, (await result.json()).data).members).toHaveLength(2);
  const child = await signIn('lintwo');
  expect((await child.json()).data.features).not.toContain('family_admin');
  const denied = await fetch(base + url, { headers: { cookie: child.headers.getSetCookie()[0]!.split(';')[0]! } });
  expect(denied.status).toBe(403);
  expect((await denied.json()).error.code).toBe('FORBIDDEN');
});
