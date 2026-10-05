import { spawnSync } from 'node:child_process';

import { describe, expect, test } from 'vitest';

function runBootstrap(password: string) {
  return spawnSync(process.execPath, [
    '--import',
    'tsx',
    'apps/server/src/entrypoints/admin.ts',
    'members:bootstrap-admin',
    '--name',
    '虚构管理员',
    '--username',
    'test-admin',
    '--password-stdin',
  ], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL_FILE: '/definitely/missing/database-url' },
    input: password,
    encoding: 'utf8',
  });
}

describe('admin password input policy', () => {
  test.each(['1234567', 'x'.repeat(129)])('rejects an out-of-policy stdin password before database access', (password) => {
    const result = runBootstrap(password);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('PASSWORD_POLICY_VIOLATION');
    expect(result.stderr).not.toContain('ADMIN_CLI_FAILURE');
  }, 15_000);
});
