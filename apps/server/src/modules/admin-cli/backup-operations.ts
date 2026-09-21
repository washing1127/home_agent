import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { BackupPreparation, BackupRepository, RestorePlan } from '@home-health/application';
import { BackupService, RestoreService } from '@home-health/application';
import { validateIsolatedRestore } from '@home-health/infrastructure';
import type { AdminApplicationServices, AdminResult, ChangePreview } from './core';

type Flags = Readonly<Record<string, string>>;
type BackupAdminDependencies = Readonly<{
  repository: BackupRepository;
  preparation: BackupPreparation;
  planRoot: string;
  restoreRoot: string;
  now?: () => Date;
}>;

async function safePath(rootInput: string, name: string): Promise<string> {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(name)) throw new Error('BACKUP_PATH_INVALID');
  await mkdir(rootInput, { recursive: true, mode: 0o700 });
  const root = await realpath(rootInput), path = resolve(root, name);
  if (!path.startsWith(`${root}${sep}`)) throw new Error('BACKUP_PATH_INVALID');
  return path;
}

function parsePlan(value: unknown): RestorePlan {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('RESTORE_PLAN_INVALID');
  const plan = value as Partial<RestorePlan>;
  const effects = plan.sideEffects;
  if (plan.schemaVersion !== 1 || typeof plan.snapshotId !== 'string' || typeof plan.recoveryPointId !== 'string' || typeof plan.targetDirectory !== 'string'
    || !effects || Object.values(effects).some(Boolean)) throw new Error('RESTORE_PLAN_INVALID');
  return plan as RestorePlan;
}

export function createBackupAdminOperations(dependencies: BackupAdminDependencies): Pick<AdminApplicationServices, 'read' | 'preview' | 'execute'> {
  const backup = new BackupService(dependencies.repository, dependencies.preparation);
  const restore = new RestoreService(dependencies.repository, async (target, plan) => {
    const restored = await validateIsolatedRestore(target, plan.sideEffects);
    if (restored.recoveryPointId !== plan.recoveryPointId) throw new Error('RESTORE_RECOVERY_POINT_MISMATCH');
  });
  const now = dependencies.now ?? (() => new Date());
  return {
    async read(command: string, flags: Flags): Promise<AdminResult> {
      if (command === 'backup:list') return { schemaVersion: 1, snapshots: await dependencies.repository.listSnapshots() };
      if (command === 'backup:verify') return { schemaVersion: 1, verification: await dependencies.repository.verifySnapshot(flags.snapshot!) };
      if (command === 'backup:status') {
        const snapshots = await dependencies.repository.listSnapshots();
        return { schemaVersion: 1, snapshotCount: snapshots.length, latest: snapshots[0] ?? null };
      }
      if (command === 'restore:verify') {
        const result = await validateIsolatedRestore(flags['restored-instance']!, { providersEnabled: false, workerEnabled: false, remindersEnabled: false, webPushEnabled: false });
        return { schemaVersion: 1, ...result };
      }
      throw new Error('UNSUPPORTED_BACKUP_READ');
    },
    async preview(command: string, flags: Flags): Promise<ChangePreview> {
      if (command === 'backup:run') return { targetId: flags['operation-key']!, current: 'not_created', next: 'encrypted_verified_snapshot', reversible: true };
      if (command === 'restore:plan') return { targetId: flags.snapshot!, current: 'verified_snapshot', next: 'isolated_restore_plan', reversible: true };
      if (command === 'restore:execute') return { targetId: flags['plan-file']!, current: 'empty_isolated_target', next: 'restored_and_verified', reversible: false };
      throw new Error('UNSUPPORTED_BACKUP_MUTATION');
    },
    async execute(command: string, flags: Flags): Promise<AdminResult> {
      if (command === 'backup:run') {
        const recoveryPointId = `backup-${now().toISOString().replaceAll(/[^0-9]/g, '').slice(0, 14)}-${flags['operation-key']!.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)}`;
        const snapshot = await backup.run(recoveryPointId, { daily: 7, weekly: 4, monthly: 12 });
        return { schemaVersion: 1, status: 'succeeded', targetId: snapshot.id, recoveryPointId };
      }
      if (command === 'restore:plan') {
        const snapshots = await dependencies.repository.listSnapshots(), snapshot = snapshots.find(item => item.id === flags.snapshot);
        if (!snapshot) throw new Error('BACKUP_SNAPSHOT_NOT_FOUND');
        const targetDirectory = await safePath(dependencies.restoreRoot, flags.target!);
        await mkdir(targetDirectory, { mode: 0o700 });
        const plan = restore.plan(snapshot.id, snapshot.recoveryPointId, targetDirectory);
        const path = await safePath(dependencies.planRoot, `${flags['operation-key']}.json`);
        await writeFile(path, JSON.stringify(plan), { mode: 0o600, flag: 'wx' });
        return { schemaVersion: 1, status: 'succeeded', targetId: snapshot.id, planFile: path };
      }
      if (command === 'restore:execute') {
        const path = await safePath(dependencies.planRoot, flags['plan-file']!);
        const plan = parsePlan(JSON.parse(await readFile(path, 'utf8')));
        await restore.execute(plan);
        return { schemaVersion: 1, status: 'succeeded', targetId: plan.snapshotId, isolated: true };
      }
      throw new Error('UNSUPPORTED_BACKUP_MUTATION');
    },
  };
}
