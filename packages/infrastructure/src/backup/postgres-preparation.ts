import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import pg from 'pg';
import type { BackupPreparation } from '@home-health/application';
import { buildBackupManifest, sha256File, type BackupAttachmentEntry } from './manifest';
import type { PgDumpAdapter } from './pg-dump';
import { validateIsolatedRestore } from './restore-validation';

type PreparationOptions = Readonly<{ connectionString: string; attachmentRoot: string; stagingRoot: string; pgDump: PgDumpAdapter; applicationVersion: string; configVersion: string; secretNamesOnly: readonly string[]; postgresVersion: string; migrationVersion: string; backupToolVersion: string }>;
type BlobRow = Readonly<{ storage_key: string; byte_size: string; content_hash: string }>;

async function controlledRoot(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 }); const root = await realpath(path), details = await lstat(root);
  if (!details.isDirectory() || details.isSymbolicLink()) throw new Error('BACKUP_ROOT_UNSAFE'); return root;
}
function recoveryPath(root: string, recoveryPointId: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(recoveryPointId)) throw new Error('BACKUP_RECOVERY_POINT_INVALID');
  const path = resolve(root, recoveryPointId); if (!path.startsWith(`${root}${sep}`)) throw new Error('BACKUP_RECOVERY_POINT_INVALID'); return path;
}
async function sourceFile(root: string, key: string): Promise<string> {
  if (!/^sha256\/[0-9a-f]{2}\/[0-9a-f]{64}$/.test(key)) throw new Error('BACKUP_ATTACHMENT_PATH_INVALID');
  const path = resolve(root, key), parent = await realpath(dirname(path));
  if (!parent.startsWith(`${root}${sep}`)) throw new Error('BACKUP_ATTACHMENT_PATH_INVALID');
  const actual = await realpath(path), details = await lstat(actual);
  if (!actual.startsWith(`${root}${sep}`) || !details.isFile() || details.isSymbolicLink()) throw new Error('BACKUP_ATTACHMENT_PATH_INVALID'); return actual;
}

export class PostgresBackupPreparation implements BackupPreparation {
  readonly #staged = new Map<string, string>();
  constructor(private readonly options: PreparationOptions) {}
  async stageConsistent(recoveryPointId: string): Promise<{ stagingDirectory: string }> {
    const stagingRoot = await controlledRoot(this.options.stagingRoot), attachmentRoot = await realpath(this.options.attachmentRoot), target = recoveryPath(stagingRoot, recoveryPointId);
    await mkdir(target, { mode: 0o700 }); const client = new pg.Client({ connectionString: this.options.connectionString }); await client.connect();
    let attachments: BackupAttachmentEntry[];
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('home-health-backup-fence'))");
      const snapshot = await client.query<{ snapshot: string }>('SELECT pg_export_snapshot() AS snapshot');
      const blobs = await client.query<BlobRow>("SELECT storage_key, byte_size::text, content_hash FROM attachment_blobs WHERE storage_status='available' ORDER BY storage_key");
      attachments = blobs.rows.map(row => ({ storageKey: row.storage_key, sizeBytes: Number(row.byte_size), sha256: row.content_hash }));
      await this.options.pgDump.dump(join(target, 'database.dump'), snapshot.rows[0]?.snapshot);
      for (const attachment of attachments) {
        const source = await sourceFile(attachmentRoot, attachment.storageKey), destination = join(target, 'attachments', attachment.storageKey);
        await mkdir(dirname(destination), { recursive: true, mode: 0o700 }); await copyFile(source, destination);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); await rm(target, { recursive: true, force: true }); throw error; }
    finally { await client.end(); }
    const attachmentList = JSON.stringify(attachments.map(item => ({ relativePath: `attachments/${item.storageKey}`, sizeBytes: item.sizeBytes, sha256: item.sha256 })));
    await writeFile(join(target, 'attachments.json'), attachmentList, { mode: 0o600 });
    const manifest = await buildBackupManifest({ recoveryPointId, createdAt: new Date().toISOString(), applicationVersion: this.options.applicationVersion, postgresVersion: this.options.postgresVersion, migrationVersion: this.options.migrationVersion, dumpFile: 'database.dump', dumpSha256: await sha256File(join(target, 'database.dump')), attachmentRoot, attachments, configVersion: this.options.configVersion, secretNamesOnly: this.options.secretNamesOnly, backupToolVersion: this.options.backupToolVersion, snapshotId: recoveryPointId });
    await writeFile(join(target, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
    const checksums = [`${manifest.database.sha256}  database.dump`, `${createHash('sha256').update(attachmentList).digest('hex')}  attachments.json`, `${await sha256File(join(target, 'manifest.json'))}  manifest.json`].join('\n');
    await writeFile(join(target, 'checksums.txt'), `${checksums}\n`, { mode: 0o600 });
    await mkdir(join(target, 'config'), { mode: 0o700 });
    await writeFile(join(target, 'config', 'configuration.json'), JSON.stringify({ schemaVersion: 1, configVersion: this.options.configVersion, secretNamesOnly: [...this.options.secretNamesOnly].sort() }), { mode: 0o600 });
    await mkdir(join(target, 'migrations'), { mode: 0o700 });
    await writeFile(join(target, 'migrations', 'version.txt'), `${this.options.migrationVersion}\n`, { mode: 0o600 });
    await writeFile(join(target, 'restore-guide.txt'), 'Restore only into an empty isolated database with Provider, Worker, reminders and Web Push disabled.\n', { mode: 0o600 });
    this.#staged.set(recoveryPointId, target); return { stagingDirectory: target };
  }
  async verifyLocal(recoveryPointId: string): Promise<void> { const target=this.#staged.get(recoveryPointId);if(!target)throw new Error('BACKUP_STAGING_NOT_FOUND');await validateIsolatedRestore(target,{providersEnabled:false,workerEnabled:false,remindersEnabled:false,webPushEnabled:false}); }
  async cleanup(recoveryPointId: string): Promise<void> { const target=this.#staged.get(recoveryPointId);if(!target)return;const root=await realpath(this.options.stagingRoot);if(target!==recoveryPath(root,recoveryPointId))throw new Error('BACKUP_STAGING_PATH_MISMATCH');await rm(target,{recursive:true,force:true});this.#staged.delete(recoveryPointId); }
}
