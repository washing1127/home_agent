import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { rm } from 'node:fs/promises';
import { buildBackupManifest, createDatabase, newDatabaseId, PgDumpAdapter, PostgresBackupPreparation, type Database, type PgDumpRunner } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';

const roots: string[] = [];
let context: TestDatabaseContext, database: Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
afterEach(async () => { await resetTestDatabase(context); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
afterAll(async()=>{await database.close();await closeTestDatabase(context);});

test('builds a v1 recovery point only when every database-referenced attachment matches size and sha256', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hh-backup-manifest-')); roots.push(root);
  const key = 'sha256/ba/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  await mkdir(join(root, 'sha256', 'ba'), { recursive: true });
  await writeFile(join(root, key), 'abc');

  const manifest = await buildBackupManifest({
    recoveryPointId: '018f0000-0000-7000-8000-000000000123', createdAt: '2026-09-21T00:00:00.000Z', applicationVersion: '0.0.0',
    postgresVersion: '17.7', migrationVersion: '0026_tts_cache', dumpFile: 'database.dump', dumpSha256: 'c'.repeat(64),
    attachmentRoot: root, attachments: [{ storageKey: key, sizeBytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }],
    configVersion: 'test-v1', secretNamesOnly: ['database.connection.url'], backupToolVersion: 'restic-test', snapshotId: 'snapshot-1',
  });

  expect(manifest).toMatchObject({ schemaVersion: 1, files: { attachmentCount: 1, totalBytes: 3 }, backupTool: { snapshotId: 'snapshot-1' } });
  await expect(buildBackupManifest({ ...manifestInput(root, key), attachments: [{ storageKey: key, sizeBytes: 4, sha256: '0'.repeat(64) }] })).rejects.toThrow('BACKUP_ATTACHMENT_INCONSISTENT');
});

test('holds an exported PostgreSQL snapshot while dumping and staging the matching immutable attachment set', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hh-backup-consistent-')), attachments = join(root, 'attachments'), staging = join(root, 'staging'); roots.push(root);
  const household = await createFictionalHousehold(database), bytes = Buffer.from('abc'), digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', key = `sha256/ba/${digest}`;
  await mkdir(join(attachments, 'sha256', 'ba'), { recursive: true }); await writeFile(join(attachments, key), bytes);
  await context.query('INSERT INTO attachment_blobs(id,household_id,content_hash,byte_size,detected_media_type,storage_backend,storage_key,storage_status) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[newDatabaseId(),household.household.id,digest,'3','application/pdf','local',key,'available']);
  const run = vi.fn<PgDumpRunner>(async invocation => { expect(invocation.args).toContain('--snapshot'); await writeFile(invocation.outputFile, 'custom-dump'); return 0; });
  const preparation = new PostgresBackupPreparation({ connectionString: process.env.TEST_DATABASE_URL!, attachmentRoot: attachments, stagingRoot: staging, pgDump: new PgDumpAdapter({ databaseUrl: process.env.TEST_DATABASE_URL!, run }), applicationVersion: 'test', configVersion: 'test-v1', secretNamesOnly: ['database.connection.url'], postgresVersion: '17.7', migrationVersion: '0026_tts_cache', backupToolVersion: 'restic-test' });
  const staged = await preparation.stageConsistent('rp-consistent-1'); await expect(preparation.verifyLocal('rp-consistent-1')).resolves.toBeUndefined();
  expect(JSON.parse(await readFile(join(staged.stagingDirectory,'manifest.json'),'utf8'))).toMatchObject({files:{attachmentCount:1,totalBytes:3}});
  expect(JSON.parse(await readFile(join(staged.stagingDirectory,'config','configuration.json'),'utf8'))).toEqual({schemaVersion:1,configVersion:'test-v1',secretNamesOnly:['database.connection.url']});
  expect(await readFile(join(staged.stagingDirectory,'migrations','version.txt'),'utf8')).toBe('0026_tts_cache\n');
  await preparation.cleanup('rp-consistent-1');
});

test('pg_dump uses custom format and service/password files without putting credentials in arguments', async () => {
  const run = vi.fn<PgDumpRunner>(async () => 0);
  await new PgDumpAdapter({ executable: '/usr/bin/pg_dump', serviceFile: '/run/secrets/pg_service', serviceName: 'home_health_backup', passwordFile: '/run/secrets/pgpass', run }).dump('/staging/database.dump');
  const call = run.mock.calls[0]![0];
  expect(call.args).toEqual(['--format=custom', '--file', '/staging/database.dump', '--dbname', 'home_health_backup']);
  expect(call.args.join(' ')).not.toContain('postgresql://');
  expect(call.env).toEqual({ PGSERVICEFILE: '/run/secrets/pg_service', PGPASSFILE: '/run/secrets/pgpass' });
});

function manifestInput(root: string, key: string) {
  return { recoveryPointId: '018f0000-0000-7000-8000-000000000123', createdAt: '2026-09-21T00:00:00.000Z', applicationVersion: '0.0.0', postgresVersion: '17.7', migrationVersion: '0026_tts_cache', dumpFile: 'database.dump', dumpSha256: 'c'.repeat(64), attachmentRoot: root, attachments: [{ storageKey: key, sizeBytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }], configVersion: 'test-v1', secretNamesOnly: ['database.connection.url'], backupToolVersion: 'restic-test', snapshotId: 'snapshot-1' };
}
