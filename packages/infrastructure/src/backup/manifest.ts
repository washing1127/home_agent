import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

export type BackupAttachmentEntry = Readonly<{ storageKey: string; sizeBytes: number; sha256: string }>;
export type BackupManifestV1 = Readonly<{
  schemaVersion: 1; recoveryPointId: string; createdAt: string; applicationVersion: string;
  database: Readonly<{ postgresVersion: string; migrationVersion: string; dumpFile: string; sha256: string }>;
  files: Readonly<{ attachmentCount: number; totalBytes: number; manifestFile: string; manifestSha256: string; includesRebuildableDerivatives: boolean }>;
  configuration: Readonly<{ configVersion: string; secretNamesOnly: readonly string[] }>;
  backupTool: Readonly<{ adapter: string; version: string; snapshotId: string }>;
}>;

export type BuildBackupManifestInput = Readonly<{
  recoveryPointId: string; createdAt: string; applicationVersion: string; postgresVersion: string; migrationVersion: string;
  dumpFile: string; dumpSha256: string; attachmentRoot: string; attachments: readonly BackupAttachmentEntry[];
  configVersion: string; secretNamesOnly: readonly string[]; backupToolVersion: string; snapshotId: string;
}>;

async function fileDigest(path: string): Promise<{ sizeBytes: number; sha256: string }> {
  const hash = createHash('sha256'); let sizeBytes = 0;
  for await (const chunk of createReadStream(path)) { const bytes = Buffer.from(chunk); sizeBytes += bytes.length; hash.update(bytes); }
  return { sizeBytes, sha256: hash.digest('hex') };
}

function attachmentPath(root: string, storageKey: string): string {
  if (!/^sha256\/[0-9a-f]{2}\/[0-9a-f]{64}$/.test(storageKey)) throw new Error('BACKUP_ATTACHMENT_PATH_INVALID');
  const safeRoot = resolve(root), path = resolve(safeRoot, storageKey);
  if (!path.startsWith(`${safeRoot}${sep}`)) throw new Error('BACKUP_ATTACHMENT_PATH_INVALID');
  return path;
}

export async function buildBackupManifest(input: BuildBackupManifestInput): Promise<BackupManifestV1> {
  for (const attachment of input.attachments) {
    const path = attachmentPath(input.attachmentRoot, attachment.storageKey);
    const details = await lstat(path).catch(() => undefined);
    if (!details?.isFile() || details.isSymbolicLink()) throw new Error('BACKUP_ATTACHMENT_INCONSISTENT');
    const actual = await fileDigest(path);
    if (actual.sizeBytes !== attachment.sizeBytes || actual.sha256 !== attachment.sha256) throw new Error('BACKUP_ATTACHMENT_INCONSISTENT');
  }
  const attachmentManifest = JSON.stringify(input.attachments.map(item => ({ relativePath: `attachments/${item.storageKey}`, sizeBytes: item.sizeBytes, sha256: item.sha256 })));
  return {
    schemaVersion: 1, recoveryPointId: input.recoveryPointId, createdAt: input.createdAt, applicationVersion: input.applicationVersion,
    database: { postgresVersion: input.postgresVersion, migrationVersion: input.migrationVersion, dumpFile: input.dumpFile, sha256: input.dumpSha256 },
    files: { attachmentCount: input.attachments.length, totalBytes: input.attachments.reduce((sum, item) => sum + item.sizeBytes, 0), manifestFile: 'attachments.json', manifestSha256: createHash('sha256').update(attachmentManifest).digest('hex'), includesRebuildableDerivatives: false },
    configuration: { configVersion: input.configVersion, secretNamesOnly: [...input.secretNamesOnly].sort() },
    backupTool: { adapter: 'restic', version: input.backupToolVersion, snapshotId: input.snapshotId },
  };
}

export async function sha256File(path: string): Promise<string> { return (await fileDigest(path)).sha256; }
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join('\0') === [...keys].sort().join('\0');
}
export async function readManifest(path: string): Promise<BackupManifestV1> {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (!exact(value, ['schemaVersion','recoveryPointId','createdAt','applicationVersion','database','files','configuration','backupTool']) || value.schemaVersion !== 1
    || typeof value.recoveryPointId !== 'string' || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)) || typeof value.applicationVersion !== 'string'
    || !exact(value.database, ['postgresVersion','migrationVersion','dumpFile','sha256']) || !Object.values(value.database).every(item => typeof item === 'string') || !/^[0-9a-f]{64}$/.test(String(value.database.sha256))
    || !exact(value.files, ['attachmentCount','totalBytes','manifestFile','manifestSha256','includesRebuildableDerivatives']) || !Number.isSafeInteger(value.files.attachmentCount) || Number(value.files.attachmentCount) < 0 || !Number.isSafeInteger(value.files.totalBytes) || Number(value.files.totalBytes) < 0 || typeof value.files.manifestFile !== 'string' || !/^[0-9a-f]{64}$/.test(String(value.files.manifestSha256)) || typeof value.files.includesRebuildableDerivatives !== 'boolean'
    || !exact(value.configuration, ['configVersion','secretNamesOnly']) || typeof value.configuration.configVersion !== 'string' || !Array.isArray(value.configuration.secretNamesOnly) || !value.configuration.secretNamesOnly.every(item => typeof item === 'string')
    || !exact(value.backupTool, ['adapter','version','snapshotId']) || !Object.values(value.backupTool).every(item => typeof item === 'string')) throw new Error('BACKUP_MANIFEST_INVALID');
  return value as unknown as BackupManifestV1;
}
