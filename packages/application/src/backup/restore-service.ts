import type { BackupRepository } from './backup-repository';

export type RestorePlan = Readonly<{ schemaVersion: 1; snapshotId: string; recoveryPointId: string; targetDirectory: string; sideEffects: Readonly<{ providersEnabled: false; workerEnabled: false; remindersEnabled: false; webPushEnabled: false }> }>;
export class RestoreService {
  constructor(private readonly repository: BackupRepository, private readonly validate: (target: string, plan: RestorePlan) => Promise<void>) {}
  plan(snapshotId: string, recoveryPointId: string, targetDirectory: string): RestorePlan { return { schemaVersion: 1, snapshotId, recoveryPointId, targetDirectory, sideEffects: { providersEnabled: false, workerEnabled: false, remindersEnabled: false, webPushEnabled: false } }; }
  async execute(plan: RestorePlan): Promise<void> { await this.repository.restoreSnapshot(plan.snapshotId, plan.targetDirectory); await this.validate(plan.targetDirectory, plan); }
}
