import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { runAdminCli } from '../../src/entrypoints/admin';
import { hashPassword } from '../../src/modules/auth/password';

let context: TestDatabaseContext;
let database: Database;
const roots: string[] = [];

beforeAll(async () => {
  context = await createTestDatabase();
  await migrateTestDatabase(context);
  database = createDatabase(process.env.TEST_DATABASE_URL!);
});
beforeEach(async () => {
  await resetTestDatabase(context);
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
afterAll(async () => {
  await database.close();
  await resetTestDatabase(context);
  await closeTestDatabase(context);
});

test('场景1：真实CLI从空系统初始化管理员并创建可登录成员和受管理儿童，重复初始化不覆盖', async () => {
  const root = await mkdtemp(join(tmpdir(), 'home-health-admin-bootstrap-'));
  roots.push(root);
  const databaseFile = join(root, 'database-url');
  const adminConfigFile = join(root, 'admin.json');
  await writeFile(databaseFile, process.env.TEST_DATABASE_URL!, { mode: 0o600 });
  const adminHash = await hashPassword('fictional-admin-password');
  const bootstrapEnv = { ...process.env, NODE_ENV: 'test', DATABASE_URL_FILE: databaseFile };

  expect(await runAdminCli(['members:bootstrap-admin', '--name', '虚构管理员', '--username', ' Admin ', '--password-hash', adminHash], bootstrapEnv)).toBe(0);
  const first = await context.query<{ household_id: string; member_id: string }>(`SELECT h.id household_id,m.id member_id FROM households h JOIN members m ON m.household_id=h.id WHERE m.role='admin'`);
  expect(first.rows).toHaveLength(1);
  expect(await database.auth.credentialSnapshot('admin')).toMatchObject({ householdId: first.rows[0]!.household_id, memberId: first.rows[0]!.member_id, role: 'admin' });

  expect(await runAdminCli(['members:bootstrap-admin', '--name', '覆盖管理员', '--username', 'replacement', '--password-hash', adminHash], bootstrapEnv)).toBe(3);
  expect((await context.query(`SELECT id FROM households`)).rows).toHaveLength(1);
  expect((await context.query(`SELECT id FROM members WHERE role='admin'`)).rows).toHaveLength(1);
  expect(await database.auth.credentialSnapshot('replacement')).toBeUndefined();

  await writeFile(adminConfigFile, JSON.stringify({ schemaVersion: 1, householdId: first.rows[0]!.household_id, memberId: first.rows[0]!.member_id, osAccount: 'fictional-operator', configVersion: 'test-v1' }), { mode: 0o600 });
  const memberHash = await hashPassword('fictional-member-password');
  const adminEnv = { ...bootstrapEnv, USER: 'fictional-operator', HOME_HEALTH_ADMIN_CONFIG_FILE: adminConfigFile };
  expect(await runAdminCli(['members:create', '--name', '虚构成员', '--kind', 'login_capable', '--username', ' Member ', '--password-hash', memberHash, '--reason', '场景1验收', '--operation-key', 'scenario-1-login'], adminEnv)).toBe(0);
  expect(await runAdminCli(['members:create', '--name', '虚构儿童', '--kind', 'managed', '--reason', '场景1验收', '--operation-key', 'scenario-1-child'], adminEnv)).toBe(0);

  const members = await context.query<{ preferred_name: string; member_kind: string; role: string }>(`SELECT preferred_name,member_kind,role FROM members ORDER BY created_at,id`);
  expect(members.rows).toEqual(expect.arrayContaining([
    { preferred_name: '虚构管理员', member_kind: 'login_capable', role: 'admin' },
    { preferred_name: '虚构成员', member_kind: 'login_capable', role: 'member' },
    { preferred_name: '虚构儿童', member_kind: 'managed', role: 'member' },
  ]));
  expect(await database.auth.credentialSnapshot('member')).toMatchObject({ role: 'member' });
  expect((await context.query(`SELECT c.id FROM member_credentials c JOIN members m ON m.id=c.member_id WHERE m.preferred_name='虚构儿童'`)).rows).toHaveLength(0);
});
