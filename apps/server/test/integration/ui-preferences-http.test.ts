import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AvatarStorage, createDatabase, type Database } from '@home-health/infrastructure';
import {
  closeTestDatabase,
  createFictionalHousehold,
  createTestDatabase,
  createTestSession,
  migrateTestDatabase,
  resetTestDatabase,
  type TestDatabaseContext,
} from '@home-health/test-support';
import { buildServer } from '../../src';

let context: TestDatabaseContext;
let database: Database;
let root: string;
const origin = 'https://health.invalid';

beforeAll(async () => {
  context = await createTestDatabase();
  await migrateTestDatabase(context);
  database = createDatabase(process.env.TEST_DATABASE_URL!);
  root = await mkdtemp(join(tmpdir(), 'hh-avatar-http-'));
});
beforeEach(() => resetTestDatabase(context));
afterAll(async () => {
  if (database) await database.close();
  if (context) { await resetTestDatabase(context); await closeTestDatabase(context); }
  if (root) await rm(root, { recursive: true, force: true });
});

async function fixture(avatarMaxBytes = 5 * 1024 * 1024) {
  const family = await createFictionalHousehold(database);
  await context.query('UPDATE members SET role=$2 WHERE id=$1', [family.operator.id, 'admin']);
  const session = await createTestSession(database, family.household.id, family.operator.id);
  const app = buildServer({
    authStore: database.auth,
    rotationSecret: 'fictional-rotation-secret-at-least-32-bytes',
    allowedOrigins: [origin],
    sessionTtlSeconds: 7_776_000,
    rotationWindowSeconds: 604_800,
    rotationOverlapSeconds: 300,
    previewRateLimitPerMinute: 30,
    redeemRateLimitPerMinute: 10,
    uiPreferencesService: database.uiPreferences,
    uiPreferencesStore: database.uiPreferencesHttp,
    avatarStorage: new AvatarStorage(root),
    avatarMaxBytes,
    avatarRateLimitPerMinute: 10,
  });
  return { app, ...family, cookie: session.cookie, csrf: session.csrf };
}

const picture = async () => Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64',
);
const writeHeaders = (cookie: string, csrf: string, expectedVersion = 1) => ({
  cookie,
  origin,
  'x-csrf-token': csrf,
  'x-avatar-expected-version': String(expectedVersion),
  'content-type': 'image/png',
});

test('preference writes require exact Origin and CSRF and reject stale versions', async () => {
  const f = await fixture();
  const payload = { schemaVersion: 1, fontScale: 'large', expectedVersion: 1 };
  expect((await f.app.inject({ method: 'PUT', url: '/api/v1/ui-preferences', headers: { cookie: f.cookie, origin: 'https://evil.invalid', 'x-csrf-token': f.csrf }, payload })).statusCode).toBe(403);
  expect((await f.app.inject({ method: 'PUT', url: '/api/v1/ui-preferences', headers: { cookie: f.cookie, origin, 'x-csrf-token': 'wrong' }, payload })).statusCode).toBe(403);
  const updated = await f.app.inject({ method: 'PUT', url: '/api/v1/ui-preferences', headers: { cookie: f.cookie, origin, 'x-csrf-token': f.csrf }, payload });
  expect(updated.statusCode).toBe(200);
  expect(updated.json().data).toMatchObject({ fontScale: 'large', version: 2 });
  const stale = await f.app.inject({ method: 'PUT', url: '/api/v1/ui-preferences', headers: { cookie: f.cookie, origin, 'x-csrf-token': f.csrf }, payload });
  expect(stale.statusCode).toBe(409);
  await f.app.close();
});

test('members upload their own and assistant avatars while admins may set a managed member avatar', async () => {
  const f = await fixture();
  const bytes = await picture();
  const self = await f.app.inject({ method: 'POST', url: '/api/v1/avatars/self', headers: writeHeaders(f.cookie, f.csrf), payload: bytes });
  expect(self.statusCode, self.body).toBe(201);
  expect(self.json().data.memberAvatar.contentUrl).toMatch(/^\/api\/v1\/avatar-assets\/.+\/content\?v=1$/);
  const assistant = await f.app.inject({ method: 'POST', url: '/api/v1/avatars/assistant', headers: writeHeaders(f.cookie, f.csrf, 2), payload: bytes });
  expect(assistant.statusCode).toBe(201);
  expect(assistant.json().data.assistantAvatar.purpose).toBe('assistant');
  const managed = await f.app.inject({ method: 'POST', url: `/api/v1/managed-members/${f.subject.id}/avatar`, headers: writeHeaders(f.cookie, f.csrf), payload: bytes });
  expect(managed.statusCode).toBe(201);
  expect(managed.json().data.purpose).toBe('member');
  await f.app.close();
});

test('avatar content is authenticated, family-isolated and privately immutable', async () => {
  const f = await fixture();
  const upload = await f.app.inject({ method: 'POST', url: '/api/v1/avatars/self', headers: writeHeaders(f.cookie, f.csrf), payload: await picture() });
  expect(upload.statusCode, upload.body).toBe(201);
  const contentUrl = upload.json().data.memberAvatar.contentUrl as string;
  expect((await f.app.inject({ method: 'GET', url: contentUrl })).statusCode).toBe(401);
  const visible = await f.app.inject({ method: 'GET', url: contentUrl, headers: { cookie: f.cookie } });
  expect(visible.statusCode).toBe(200);
  expect(visible.headers['content-type']).toMatch(/^image\/webp/);
  expect(visible.headers['cache-control']).toBe('private, max-age=31536000, immutable');

  const other = await createFictionalHousehold(database);
  const session = await createTestSession(database, other.household.id, other.operator.id);
  expect((await f.app.inject({ method: 'GET', url: contentUrl, headers: { cookie: session.cookie } })).statusCode).toBe(404);
  await f.app.close();
});

test('avatar upload reports forged images and byte limits without changing preferences', async () => {
  const f = await fixture(64);
  const forged = await f.app.inject({ method: 'POST', url: '/api/v1/avatars/self', headers: writeHeaders(f.cookie, f.csrf), payload: Buffer.from('not a png') });
  expect(forged.statusCode).toBe(400);
  expect(forged.json().error.code).toBe('AVATAR_TYPE_UNSUPPORTED');
  const oversized = await f.app.inject({ method: 'POST', url: '/api/v1/avatars/self', headers: writeHeaders(f.cookie, f.csrf), payload: Buffer.alloc(65) });
  expect(oversized.statusCode).toBe(413);
  expect((await f.app.inject({ method: 'GET', url: '/api/v1/ui-preferences', headers: { cookie: f.cookie } })).json().data.memberAvatar).toBeNull();
  await f.app.close();
});
