import { describe, expect, test, vi } from 'vitest';

import { createPgBossTaskQueue } from '../src/tasks/pg-boss-task-queue';

describe('PgBossTaskQueue', () => {
  test('routes pg-boss error events to the configured safe handler', () => {
    const onError = vi.fn();
    const queue = createPgBossTaskQueue(
      'postgresql://fictional:fictional@127.0.0.1:5432/fictional',
      'pgboss_test',
      onError,
    );
    const failure = new Error('connection terminated');

    expect(() => queue.boss.emit('error', failure)).not.toThrow();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(failure);
  });
});
