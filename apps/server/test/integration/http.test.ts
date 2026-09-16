import { afterEach, expect, test } from 'vitest';
import { buildServer } from '../../src/index';
const app = buildServer();
afterEach(async () => { await app.close(); });
test('serves health over a real HTTP socket', async () => {
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const response = await fetch(`${address}/health`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});
