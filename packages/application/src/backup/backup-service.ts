import type { BackupRepository, BackupRetentionPolicy, BackupSnapshotRef } from './backup-repository';

export interface BackupPreparation {
  stageConsistent(recoveryPointId: string): Promise<{ stagingDirectory: string }>;
  verifyLocal(recoveryPointId: string): Promise<void>;
  cleanup(recoveryPointId: string): Promise<void>;
}

export class BackupService {
  constructor(private readonly repository: BackupRepository, private readonly preparation: BackupPreparation) {}
  async run(recoveryPointId: string, retention: BackupRetentionPolicy): Promise<BackupSnapshotRef> {
    try {
      const staged = await this.preparation.stageConsistent(recoveryPointId); await this.preparation.verifyLocal(recoveryPointId);
      const snapshot = await this.repository.createSnapshot({ recoveryPointId, stagingDirectory: staged.stagingDirectory });
      const verification = await this.repository.verifySnapshot(snapshot.id); if (!verification.readable) throw new Error('BACKUP_REMOTE_VERIFICATION_FAILED');
      await this.repository.applyRetention(retention); return snapshot;
    } finally { await this.preparation.cleanup(recoveryPointId); }
  }
}
