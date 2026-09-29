import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import * as contracts from '@home-health/contracts';
import * as domain from '@home-health/domain';
import * as application from '@home-health/application';
import * as infrastructure from '@home-health/infrastructure';
import * as testSupport from '@home-health/test-support';
import { buildServer } from '@home-health/server';
import { App } from '@home-health/pwa';

test('all seven workspace packages expose importable ESM entries', () => {
  for (const entry of [contracts, domain, application, infrastructure, testSupport]) {
    expect(entry).toBeDefined();
  }
  expect(buildServer).toBeTypeOf('function');
  expect(App).toBeTypeOf('function');
});
test('health check exposes only process health; no business routes exist', async () => {
  const app = buildServer();
  try {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect((await app.inject({ method: 'GET', url: '/api/v1/session' })).statusCode).toBe(404);
  } finally { await app.close(); }
});

test('v1 does not register legacy reminder, todo, or push routes', async () => {
  const app = buildServer({
    authStore: {} as never, rotationSecret: 'fictional-rotation-secret-with-32-bytes', allowedOrigins: [],
    sessionTtlSeconds: 3600, rotationWindowSeconds: 300, rotationOverlapSeconds: 30,
    previewRateLimitPerMinute: 10, redeemRateLimitPerMinute: 10,
    reminderStore: {} as never, pushStore: {} as never, pushPublicKey: 'fictional-public-key',
  });
  try {
    for (const [method, url] of [
      ['GET', '/api/v1/todos/today'],
      ['POST', '/api/v1/reminder-instances/legacy/complete'],
      ['POST', '/api/v1/reminder-instances/legacy/snooze'],
      ['POST', '/api/v1/reminders/legacy/cancel'],
      ['GET', '/api/v1/push-subscription/config'],
      ['PUT', '/api/v1/push-subscription'],
      ['DELETE', '/api/v1/push-subscription/legacy'],
    ] as const) expect((await app.inject({ method, url })).statusCode).toBe(404);
  } finally { await app.close(); }
});

test('production server serves the built PWA shell at the root path', async () => {
  const publicRoot = await mkdtemp(join(tmpdir(), 'home-health-pwa-'));
  await writeFile(join(publicRoot, 'index.html'), '<!doctype html><title>家庭健康助理</title>');
  const app = buildServer(undefined, { publicRoot });
  try {
    const response = await app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toContain('家庭健康助理');
  } finally {
    await app.close();
    await rm(publicRoot, { recursive: true, force: true });
  }
});
