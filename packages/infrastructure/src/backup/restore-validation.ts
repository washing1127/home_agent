import { createHash } from 'node:crypto';
import { readFile, lstat, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { readManifest, sha256File } from './manifest';

export type IsolatedSideEffects = Readonly<{ providersEnabled: boolean; workerEnabled: boolean; remindersEnabled: boolean; webPushEnabled: boolean }>;
export interface RestoreDatabaseConnection { query<Row extends Record<string, unknown>>(sql: string): Promise<{ rows: Row[] }> }

async function controlled(root: string, relative: string): Promise<string> {
  if (relative.startsWith('/') || relative.includes('..')) throw new Error('RESTORE_PATH_INVALID');
  const safeRoot = await realpath(root), lexical = resolve(safeRoot, relative);
  if (!lexical.startsWith(`${safeRoot}${sep}`)) throw new Error('RESTORE_PATH_INVALID');
  const path = await realpath(lexical).catch(() => { throw new Error('RESTORE_PATH_INVALID'); });
  if (!path.startsWith(`${safeRoot}${sep}`)) throw new Error('RESTORE_PATH_INVALID'); return path;
}

export async function validateIsolatedRestore(root: string, sideEffects: IsolatedSideEffects): Promise<{ recoveryPointId: string; attachmentCount: number }> {
  if (Object.values(sideEffects).some(Boolean)) throw new Error('RESTORE_SIDE_EFFECTS_MUST_BE_DISABLED');
  const manifest = await readManifest(await controlled(root, 'manifest.json'));
  const dumpPath = await controlled(root, manifest.database.dumpFile);
  const dumpInfo = await lstat(dumpPath).catch(() => undefined);
  if (!dumpInfo?.isFile() || dumpInfo.size === 0 || await sha256File(dumpPath) !== manifest.database.sha256) throw new Error('RESTORE_DATABASE_INCONSISTENT');
  const listPath = await controlled(root, manifest.files.manifestFile), listBytes = await readFile(listPath);
  if (createHash('sha256').update(listBytes).digest('hex') !== manifest.files.manifestSha256) throw new Error('RESTORE_ATTACHMENT_MANIFEST_INCONSISTENT');
  const parsed: unknown = JSON.parse(listBytes.toString('utf8'));
  if (!Array.isArray(parsed) || !parsed.every(entry => !!entry && typeof entry === 'object' && !Array.isArray(entry) && Object.keys(entry).sort().join('\0') === ['relativePath','sha256','sizeBytes'].sort().join('\0') && typeof entry.relativePath === 'string' && Number.isSafeInteger(entry.sizeBytes) && Number(entry.sizeBytes) >= 0 && typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.sha256))) throw new Error('RESTORE_ATTACHMENT_MANIFEST_INVALID');
  const entries = parsed as Array<{ relativePath: string; sizeBytes: number; sha256: string }>;
  if (entries.length !== manifest.files.attachmentCount) throw new Error('RESTORE_ATTACHMENT_INCONSISTENT');
  for (const entry of entries) {
    const path = await controlled(root, entry.relativePath), details = await lstat(path).catch(() => undefined);
    if (!details?.isFile() || details.isSymbolicLink() || details.size !== entry.sizeBytes || await sha256File(path) !== entry.sha256) throw new Error('RESTORE_ATTACHMENT_INCONSISTENT');
  }
  return { recoveryPointId: manifest.recoveryPointId, attachmentCount: entries.length };
}

export async function validateRestoredDatabase(connection: RestoreDatabaseConnection): Promise<Record<string, number>> {
  await connection.query('SET CONSTRAINTS ALL IMMEDIATE');
  const tables = ['households', 'members', 'messages', 'attachments', 'source_items', 'memories', 'reminders', 'task_records'] as const;
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const result = await connection.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table}`);
    counts[table] = Number(result.rows[0]?.count ?? 0);
  }
  const missingBlobs = await connection.query<{ count: string }>('SELECT count(*)::text AS count FROM attachments a LEFT JOIN attachment_blobs b ON b.id=a.blob_id AND b.household_id=a.household_id WHERE b.id IS NULL');
  if (Number(missingBlobs.rows[0]?.count ?? 0) !== 0) throw new Error('RESTORE_DATABASE_RELATION_INCONSISTENT');
  return counts;
}
