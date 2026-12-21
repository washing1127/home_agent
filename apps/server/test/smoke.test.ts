import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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

test('the public Android download serves the exact binary without a session, supports resume and keeps missing files out of downloads',async()=>{
  const publicRoot=await mkdtemp(join(tmpdir(),'home-release-'));
  const dir=join(publicRoot,'downloads');
  await mkdir(dir);
  const bytes=Buffer.from([80,75,3,4,0,255]);
  const url='/downloads/family-assistant.apk';
  await writeFile(join(dir,'family-assistant.apk'),bytes);
  await writeFile(join(dir,'android.json'),'{}');
  const app=buildServer(undefined,{publicRoot});
  try {
    const result=await app.inject({method:'GET',url});
    expect(result.statusCode).toBe(200);
    expect(result.rawPayload).toEqual(bytes);
    expect(result.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(result.headers['content-disposition']).toBe('attachment; filename="family-assistant.apk"');
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.headers['set-cookie']).toBeUndefined();
    expect((await app.inject({method:'GET',url:'/downloads/android.json'})).headers['cache-control']).toBe('no-store');
    const part=await app.inject({method:'GET',url,headers:{range:'bytes=2-4'}});
    expect(part.statusCode).toBe(206);
    expect(part.rawPayload).toEqual(bytes.subarray(2,5));
    await rm(join(dir,'family-assistant.apk'));
    const missing=await app.inject({method:'GET',url});
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-disposition']).toBeUndefined();
  } finally {
    await app.close();
    await rm(publicRoot,{recursive:true,force:true});
  }
});
