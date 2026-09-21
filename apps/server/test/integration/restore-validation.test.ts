import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { createDatabase, validateIsolatedRestore, validateRestoredDatabase, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';

const roots: string[] = [];
let database: TestDatabaseContext;
let applicationDatabase: Database;
beforeAll(async () => { database = await createTestDatabase(); await migrateTestDatabase(database); applicationDatabase = createDatabase(process.env.TEST_DATABASE_URL!); });
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));
afterEach(async () => resetTestDatabase(database));
afterAll(async () => { await applicationDatabase.close(); await closeTestDatabase(database); });

test('accepts one recovery point with disabled side effects and validates restored attachment hashes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hh-restore-')); roots.push(root);
  await mkdir(join(root, 'attachments'), { recursive: true }); await writeFile(join(root, 'attachments', 'file.bin'), 'abc');
  await writeFile(join(root, 'database.dump'), 'dump');
  const list = JSON.stringify([{ relativePath: 'attachments/file.bin', sizeBytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }]);
  await writeFile(join(root, 'attachments.json'), list);
  await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest('rp-1', list)));

  await expect(validateIsolatedRestore(root, { providersEnabled: false, workerEnabled: false, remindersEnabled: false, webPushEnabled: false })).resolves.toMatchObject({ recoveryPointId: 'rp-1', attachmentCount: 1 });
  await expect(validateIsolatedRestore(root, { providersEnabled: true, workerEnabled: false, remindersEnabled: false, webPushEnabled: false })).rejects.toThrow('RESTORE_SIDE_EFFECTS_MUST_BE_DISABLED');
});

test('validates restored core tables and database constraints without starting side-effecting services', async () => {
  await createFictionalHousehold(applicationDatabase);
  await expect(validateRestoredDatabase(database)).resolves.toMatchObject({ households: 1, members: 2 });
});

test('rejects a mixed or corrupted recovery point', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hh-restore-corrupt-')); roots.push(root);
  await mkdir(join(root, 'attachments'), { recursive: true }); await writeFile(join(root, 'attachments', 'file.bin'), 'changed');
  await writeFile(join(root, 'database.dump'), 'dump');
  const list = JSON.stringify([{ relativePath: 'attachments/file.bin', sizeBytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }]);
  await writeFile(join(root, 'attachments.json'), list);
  await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest('rp-1', list)));
  await expect(validateIsolatedRestore(root, { providersEnabled: false, workerEnabled: false, remindersEnabled: false, webPushEnabled: false })).rejects.toThrow('RESTORE_ATTACHMENT_INCONSISTENT');
});

function manifest(recoveryPointId: string, list: string) { return { schemaVersion: 1, recoveryPointId, createdAt: '2026-09-21T00:00:00.000Z', applicationVersion: '0.0.0', database: { postgresVersion: '17.7', migrationVersion: '0026_tts_cache', dumpFile: 'database.dump', sha256: createHash('sha256').update('dump').digest('hex') }, files: { attachmentCount: 1, totalBytes: 3, manifestFile: 'attachments.json', manifestSha256: createHash('sha256').update(list).digest('hex'), includesRebuildableDerivatives: false }, configuration: { configVersion: 'test-v1', secretNamesOnly: [] }, backupTool: { adapter: 'restic', version: 'test', snapshotId: 'snap-1' } }; }
