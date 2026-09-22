import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';

const run = promisify(execFile);
const wrapper = 'scripts/fault-injection/run-with-timeout.sh';
const backupDrill = 'scripts/fault-injection/run-backup-restore-drill.sh';

describe('fault drill command timeout', () => {
  test('preserves a successful command result', async () => {
    const result = await run(wrapper, ['2', 'sh', '-c', 'printf bounded']);
    expect(result.stdout).toBe('bounded');
  });

  test('rejects invalid deadlines before starting a command', async () => {
    await expect(run(wrapper, ['0', 'true'])).rejects.toMatchObject({ code: 2 });
  });

  test('terminates a command at its deadline with the conventional timeout status', async () => {
    const started = Date.now();
    await expect(run(wrapper, ['1', 'sleep', '10'])).rejects.toMatchObject({ code: 124 });
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});

describe('backup restore drill safety boundary', () => {
  test('refuses to start without an explicit local test database', async () => {
    await expect(run(backupDrill, [], { env: { PATH: process.env.PATH ?? '' } })).rejects.toMatchObject({ code: 2 });
  });
});
