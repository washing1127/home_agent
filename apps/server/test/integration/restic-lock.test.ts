import { expect, test, vi } from 'vitest';
import { ResticBackupRepository, type CommandRunner } from '@home-health/infrastructure';

test('uses fixed restic arguments and passes repository/password through controlled environment files', async () => {
  const run = vi.fn<CommandRunner>(async () => ({ stdout: JSON.stringify([{ id: 'f'.repeat(64), short_id: 'ffffffff', time: '2026-09-21T00:00:00Z', tags: ['recovery-point:rp-1'] }]), stderr: '', exitCode: 0 }));
  const repository = new ResticBackupRepository({ executable: '/opt/restic/restic', repositoryFile: '/run/secrets/restic_repository', passwordFile: '/run/secrets/restic_password', run });
  await repository.listSnapshots();
  const invocation = run.mock.calls[0]![0];
  expect(invocation.args).toEqual(['snapshots', '--json']);
  expect(invocation.args.join(' ')).not.toMatch(/secret|password|repository/i);
  expect(invocation.env).toMatchObject({ RESTIC_REPOSITORY_FILE: '/run/secrets/restic_repository', RESTIC_PASSWORD_FILE: '/run/secrets/restic_password' });
});

test('backs up the staging directory as the snapshot root without exposing its path in arguments', async () => {
  const run = vi.fn<CommandRunner>(async () => ({ stdout: JSON.stringify({ message_type: 'summary', snapshot_id: 'snap-1' }), stderr: '', exitCode: 0 }));
  const repository = new ResticBackupRepository({ executable: 'restic', repositoryFile: '/secure/repo', passwordFile: '/secure/password', run });
  await repository.createSnapshot({ recoveryPointId: 'rp-1', stagingDirectory: '/controlled/staging/rp-1' });
  expect(run.mock.calls[0]![0]).toMatchObject({ args: ['backup', '--json', '--tag', 'recovery-point:rp-1', '--', '.'], cwd: '/controlled/staging/rp-1' });
});

test('unlocks only after age threshold, no active task, a second unchanged check and an audit', async () => {
  const run = vi.fn<CommandRunner>(async ({ args }) => args[0] === 'list' ? ({ stdout: JSON.stringify([{ id: 'lock-1', time: '2026-09-20T00:00:00Z', hostname: 'backup-host', pid: 12 }]), stderr: '', exitCode: 0 }) : ({ stdout: '', stderr: '', exitCode: 0 }));
  const audit = vi.fn(async () => undefined), wait = vi.fn(async () => undefined);
  const repository = new ResticBackupRepository({ executable: 'restic', repositoryFile: '/secure/repo', passwordFile: '/secure/password', run, now: () => new Date('2026-09-21T00:00:00Z'), wait, audit });
  expect(await repository.recoverStaleLocks({ staleAfterMs: 60_000, confirmationDelayMs: 10, hasActiveTask: async () => false, isOwnerDefinitelyInactive: async () => true })).toBe(true);
  expect(wait).toHaveBeenCalledWith(10);
  expect(run.mock.calls.some(([call]) => call.args[0] === 'unlock')).toBe(true);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ operation: 'backup.restic.unlock', lockId: 'lock-1' }));
});

test('refuses to unlock when a backup task is active', async () => {
  const run = vi.fn<CommandRunner>(async () => ({ stdout: JSON.stringify([{ id: 'lock-1', time: '2026-09-20T00:00:00Z', hostname: 'backup-host', pid: 12 }]), stderr: '', exitCode: 0 }));
  const repository = new ResticBackupRepository({ executable: 'restic', repositoryFile: '/secure/repo', passwordFile: '/secure/password', run });
  expect(await repository.recoverStaleLocks({ staleAfterMs: 60_000, confirmationDelayMs: 0, hasActiveTask: async () => true, isOwnerDefinitelyInactive: async () => true })).toBe(false);
  expect(run.mock.calls.some(([call]) => call.args[0] === 'unlock')).toBe(false);
});

test('refuses a fresh lock and a lock that changes during the confirmation window', async () => {
  const fresh = vi.fn<CommandRunner>(async () => ({ stdout: JSON.stringify([{ id: 'lock-1', time: '2026-09-20T23:59:30Z', hostname: 'backup-host', pid: 12 }]), stderr: '', exitCode: 0 }));
  const freshRepository = new ResticBackupRepository({ executable: 'restic', repositoryFile: '/secure/repo', passwordFile: '/secure/password', run: fresh, now: () => new Date('2026-09-21T00:00:00Z') });
  expect(await freshRepository.recoverStaleLocks({ staleAfterMs: 60_000, confirmationDelayMs: 0, hasActiveTask: async () => false, isOwnerDefinitelyInactive: async () => true })).toBe(false);

  let reads = 0;
  const changed = vi.fn<CommandRunner>(async ({ args }) => args[0] === 'list' ? ({ stdout: JSON.stringify([{ id: 'lock-1', time: reads++ === 0 ? '2026-09-20T00:00:00Z' : '2026-09-20T00:00:01Z', hostname: 'backup-host', pid: 12 }]), stderr: '', exitCode: 0 }) : ({ stdout: '', stderr: '', exitCode: 0 }));
  const changedRepository = new ResticBackupRepository({ executable: 'restic', repositoryFile: '/secure/repo', passwordFile: '/secure/password', run: changed, now: () => new Date('2026-09-21T00:00:00Z') });
  expect(await changedRepository.recoverStaleLocks({ staleAfterMs: 60_000, confirmationDelayMs: 0, hasActiveTask: async () => false, isOwnerDefinitelyInactive: async () => true })).toBe(false);
  expect(changed.mock.calls.some(([call]) => call.args[0] === 'unlock')).toBe(false);
});

test('refuses to unlock when the remote lock owner cannot be proven inactive', async () => {
  const run = vi.fn<CommandRunner>(async () => ({ stdout: JSON.stringify([{ id: 'lock-remote', time: '2026-09-20T00:00:00Z', hostname: 'other-host', pid: 99 }]), stderr: '', exitCode: 0 }));
  const repository = new ResticBackupRepository({ executable: 'restic', repositoryFile: '/secure/repo', passwordFile: '/secure/password', run, now: () => new Date('2026-09-21T00:00:00Z') });
  expect(await repository.recoverStaleLocks({ staleAfterMs: 60_000, confirmationDelayMs: 0, hasActiveTask: async () => false, isOwnerDefinitelyInactive: async () => false })).toBe(false);
  expect(run.mock.calls.some(([call]) => call.args[0] === 'unlock')).toBe(false);
});
