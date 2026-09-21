import { expect, test, vi } from 'vitest';
import { BackupService, RestoreService, type BackupPreparation, type BackupRepository } from '../src';

function repository(): BackupRepository {
  return { createSnapshot: vi.fn(async input => ({ id: 'snap-1', recoveryPointId: input.recoveryPointId, createdAt: '2026-09-21T00:00:00Z' })), listSnapshots: vi.fn(async () => []), verifySnapshot: vi.fn(async id => ({ snapshotId: id, readable: true, verifiedAt: '2026-09-21T00:00:00Z' })), restoreSnapshot: vi.fn(async () => undefined), applyRetention: vi.fn(async () => undefined) };
}

test('applies retention only after remote verification and always cleans staging', async () => {
  const repo = repository(), cleanup = vi.fn(async () => undefined);
  const preparation: BackupPreparation = { stageConsistent: vi.fn(async () => ({ stagingDirectory: '/controlled/staging/rp-1' })), verifyLocal: vi.fn(async () => undefined), cleanup };
  const result = await new BackupService(repo, preparation).run('rp-1', { daily: 7, weekly: 4, monthly: 12 });
  expect(result.id).toBe('snap-1'); expect(repo.applyRetention).toHaveBeenCalledAfter(vi.mocked(repo.verifySnapshot)); expect(cleanup).toHaveBeenCalledWith('rp-1');

  vi.mocked(repo.verifySnapshot).mockResolvedValueOnce({ snapshotId: 'snap-2', readable: false, verifiedAt: '2026-09-21T00:00:00Z' });
  await expect(new BackupService(repo, preparation).run('rp-2', { daily: 7, weekly: 4, monthly: 12 })).rejects.toThrow('BACKUP_REMOTE_VERIFICATION_FAILED');
  expect(cleanup).toHaveBeenCalledWith('rp-2');

  cleanup.mockRejectedValueOnce(new Error('staging cleanup failed'));
  await expect(new BackupService(repo, preparation).run('rp-3', { daily: 7, weekly: 4, monthly: 12 })).rejects.toThrow('staging cleanup failed');
});

test('restore plans always disable external effects before repository restore', async () => {
  const repo = repository(), validate = vi.fn(async () => undefined), service = new RestoreService(repo, validate);
  const plan = service.plan('snap-1', 'rp-1', '/isolated/rp-1');
  expect(Object.values(plan.sideEffects)).toEqual([false, false, false, false]);
  await service.execute(plan); expect(repo.restoreSnapshot).toHaveBeenCalledWith('snap-1', '/isolated/rp-1'); expect(validate).toHaveBeenCalledWith('/isolated/rp-1', plan);
});
