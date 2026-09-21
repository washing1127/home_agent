import { expect, test, vi } from 'vitest';
import { migrateWithRetry } from '../src/bootstrap/migration-retry';

test('retries transient migration failures with bounded injected delays', async () => {
  const migrate = vi.fn()
    .mockRejectedValueOnce(new Error('connection refused'))
    .mockRejectedValueOnce(new Error('connection reset'))
    .mockResolvedValue(undefined);
  const wait = vi.fn(async () => undefined);

  await migrateWithRetry(migrate, { attempts: 5, delayMs: 1000, wait });

  expect(migrate).toHaveBeenCalledTimes(3);
  expect(wait).toHaveBeenCalledTimes(2);
  expect(wait).toHaveBeenNthCalledWith(1, 1000);
});

test('stops after the configured migration attempt limit', async () => {
  const failure = new Error('database unavailable');
  const migrate = vi.fn().mockRejectedValue(failure);
  const wait = vi.fn(async () => undefined);

  await expect(migrateWithRetry(migrate, { attempts: 3, delayMs: 1000, wait })).rejects.toBe(failure);
  expect(migrate).toHaveBeenCalledTimes(3);
  expect(wait).toHaveBeenCalledTimes(2);
});
