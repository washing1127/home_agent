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
