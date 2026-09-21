export type BackupSnapshotInput = Readonly<{ recoveryPointId: string; stagingDirectory: string }>;
export type BackupSnapshotRef = Readonly<{ id: string; recoveryPointId: string; createdAt: string }>;
export type BackupVerificationResult = Readonly<{ snapshotId: string; readable: boolean; verifiedAt: string }>;
export type BackupRetentionPolicy = Readonly<{ daily: number; weekly: number; monthly: number }>;

export interface BackupRepository {
  createSnapshot(input: BackupSnapshotInput): Promise<BackupSnapshotRef>;
  listSnapshots(): Promise<readonly BackupSnapshotRef[]>;
  verifySnapshot(snapshotId: string): Promise<BackupVerificationResult>;
  restoreSnapshot(snapshotId: string, targetDirectory: string): Promise<void>;
  applyRetention(policy: BackupRetentionPolicy): Promise<void>;
}
