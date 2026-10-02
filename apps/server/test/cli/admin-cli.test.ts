import { describe, expect, test, vi } from 'vitest';
import { createAdminCli, InMemoryOperationLedger, type AdminApplicationServices } from '../../src/modules/admin-cli/core';
import { createBackupAdminOperations } from '../../src/modules/admin-cli/backup-operations';
import { assertWorkerAllowed, isolatedRuntimePolicy } from '../../src/bootstrap/isolated-runtime';

const target = '018f0000-0000-7000-8000-000000000123';
function services(): AdminApplicationServices {
  return {
    read: vi.fn(async () => ({ items: [] })),
    preview: vi.fn(async (_command, input) => ({ targetId: String(input.device ?? input.target), current: 'active', next: 'revoked', reversible: false })),
    execute: vi.fn(async () => ({ status: 'succeeded', targetId: target })),
  };
}

describe('admin CLI safety boundary', () => {
  test('rejects execution when the trusted CLI actor is not an administrator', async () => {
    const result = await createAdminCli({ actor: { memberId: target, householdId: target, role: 'member', osAccount: 'operator' }, services: services(), ledger: new InMemoryOperationLedger() }).run(['members:list']);
    expect(result).toMatchObject({ exitCode: 4, errorCode: 'ADMIN_REQUIRED' });
  });

  test('rejects a high-risk operation without a reason', async () => {
    const result = await createAdminCli({ actor: { memberId: target, householdId: target, role: 'admin', osAccount: 'operator' }, services: services(), ledger: new InMemoryOperationLedger() }).run(['devices:revoke', '--device', target, '--operation-key', 'revoke-1'], async () => `CONFIRM ${target}`);
    expect(result).toMatchObject({ exitCode: 2, errorCode: 'REASON_REQUIRED' });
  });

  test('shows the exact change and rejects an incorrect confirmation phrase', async () => {
    const output: string[] = [];
    const api = services();
    const result = await createAdminCli({ actor: { memberId: target, householdId: target, role: 'admin', osAccount: 'operator' }, services: api, ledger: new InMemoryOperationLedger(), write: value => output.push(value) }).run(['devices:revoke', '--device', target, '--reason', 'lost device', '--operation-key', 'revoke-2'], async () => 'yes');
    expect(output.join('\n')).toContain(`active -> revoked`);
    expect(result).toMatchObject({ exitCode: 4, errorCode: 'CONFIRMATION_MISMATCH' });
    expect(api.execute).not.toHaveBeenCalled();
  });

  test('accepts an exact non-secret confirm-target without reading stdin again', async () => {
    const api = services();
    const prompt = vi.fn(async () => '');
    const result = await createAdminCli({ actor: { memberId: target, householdId: target, role: 'admin', osAccount: 'operator' }, services: api, ledger: new InMemoryOperationLedger() }).run([
      'devices:revoke', '--device', target, '--reason', 'lost device', '--operation-key', 'revoke-noninteractive', '--confirm-target', target,
    ], prompt);

    expect(result.exitCode).toBe(0);
    expect(prompt).not.toHaveBeenCalled();
    expect(api.preview).toHaveBeenCalledWith('devices:revoke', { device: target, reason: 'lost device', 'operation-key': 'revoke-noninteractive' });
  });

  test('replays the same operation-key and rejects the key with changed parameters', async () => {
    const api = services(), ledger = new InMemoryOperationLedger();
    const cli = createAdminCli({ actor: { memberId: target, householdId: target, role: 'admin', osAccount: 'operator' }, services: api, ledger });
    const args = ['devices:revoke', '--device', target, '--reason', 'lost device', '--operation-key', 'once'];
    expect((await cli.run(args, async () => `CONFIRM ${target}`)).exitCode).toBe(0);
    expect((await cli.run(args, async () => `CONFIRM ${target}`)).replayed).toBe(true);
    expect((await cli.run(['devices:revoke', '--device', target, '--reason', 'different', '--operation-key', 'once'], async () => `CONFIRM ${target}`)).errorCode).toBe('OPERATION_KEY_CONFLICT');
    expect(api.execute).toHaveBeenCalledTimes(1);
  });

  test('never prints complete invitation, cookie, API key, attachment path or health body', async () => {
    const output: string[] = [], api = services();
    vi.mocked(api.read).mockResolvedValue({ schemaVersion: 1, invitationUrl: 'https://example.invalid/invite/full-token', cookie: 'session=secret', apiKey: 'sk-secret', attachmentPath: '/private/family/report.pdf', healthText: 'private diagnosis', status: 'ok' });
    await createAdminCli({ actor: { memberId: target, householdId: target, role: 'admin', osAccount: 'operator' }, services: api, ledger: new InMemoryOperationLedger(), write: value => output.push(value) }).run(['system:status', '--json']);
    expect(output.join('\n')).toContain('schemaVersion');
    expect(output.join('\n')).not.toMatch(/full-token|session=secret|sk-secret|\/private\/family|private diagnosis/);
  });

  test('retires invitation management commands', async () => {
    const api=services(),cli=createAdminCli({actor:{memberId:target,householdId:target,role:'admin',osAccount:'operator'},services:api,ledger:new InMemoryOperationLedger()});
    expect(await cli.run(['invitations:create'])).toEqual({exitCode:2,errorCode:'UNKNOWN_COMMAND'});
    expect(api.execute).not.toHaveBeenCalled();
  });

  test('exposes a read-only audit listing without requiring a mutation reason', async () => {
    const api=services(),cli=createAdminCli({actor:{memberId:target,householdId:target,role:'admin',osAccount:'operator'},services:api,ledger:new InMemoryOperationLedger()});
    expect((await cli.run(['audit:list','--limit','25'])).exitCode).toBe(0);
    expect(api.read).toHaveBeenCalledWith('audit:list',{limit:'25'});
    expect(api.execute).not.toHaveBeenCalled();
  });

  test('registers backup reads and requires exact confirmation for isolated restore plans', async () => {
    const api = services();
    vi.mocked(api.read).mockResolvedValue({ schemaVersion: 1, snapshots: [{ id: 'snapshot-1', status: 'verified' }] });
    vi.mocked(api.preview).mockResolvedValue({ targetId: 'snapshot-1', current: 'verified', next: 'isolated_restore_plan', reversible: true });
    const cli = createAdminCli({ actor: { memberId: target, householdId: target, role: 'admin', osAccount: 'operator' }, services: api, ledger: new InMemoryOperationLedger() });
    expect((await cli.run(['backup:list'])).exitCode).toBe(0);
    const restore = ['restore:plan', '--snapshot', 'snapshot-1', '--target', 'isolated-1', '--reason', 'quarterly drill', '--operation-key', 'restore-plan-1'];
    expect((await cli.run(restore, async () => 'wrong')).errorCode).toBe('CONFIRMATION_MISMATCH');
    expect(api.execute).not.toHaveBeenCalled();
  });

  test('dispatches backup commands to real backup services instead of the generic admin store', async () => {
    const repository = {
      createSnapshot: vi.fn(async () => ({ id: 'f'.repeat(64), recoveryPointId: 'rp', createdAt: new Date().toISOString() })),
      listSnapshots: vi.fn(async () => [{ id: 'f'.repeat(64), recoveryPointId: 'rp', createdAt: new Date().toISOString() }]),
      verifySnapshot: vi.fn(async (snapshotId: string) => ({ snapshotId, readable: true, verifiedAt: new Date().toISOString() })),
      restoreSnapshot: vi.fn(async () => undefined), applyRetention: vi.fn(async () => undefined),
    };
    const preparation = { stageConsistent: vi.fn(async () => ({ stagingDirectory: '/tmp/staged' })), verifyLocal: vi.fn(async () => undefined), cleanup: vi.fn(async () => undefined) };
    const api = createBackupAdminOperations({ repository, preparation, planRoot: '/tmp/home-health-test-plans', restoreRoot: '/tmp/home-health-test-restores', now: () => new Date('2026-09-21T00:00:00Z') });
    const cli = createAdminCli({ actor: { memberId: target, householdId: target, role: 'admin', osAccount: 'operator' }, services: api, ledger: new InMemoryOperationLedger() });
    expect((await cli.run(['backup:list'])).exitCode).toBe(0);
    expect((await cli.run(['backup:run', '--reason', 'scheduled backup', '--operation-key', 'backup-1'])).exitCode).toBe(0);
    expect(preparation.stageConsistent).toHaveBeenCalledOnce();
    expect(repository.createSnapshot).toHaveBeenCalledOnce();
    expect(repository.applyRetention).toHaveBeenCalledWith({ daily: 7, weekly: 4, monthly: 12 });
  });

  test('audits a successful external operation before persisting its replay result', async () => {
    const api = services(), ledger = new InMemoryOperationLedger(), order: string[] = [];
    api.auditSuccess = vi.fn(async () => { order.push('audit'); });
    const originalPut = ledger.put.bind(ledger);
    ledger.put = async (key, entry) => { order.push('ledger'); await originalPut(key, entry); };
    const cli = createAdminCli({ actor: { memberId: target, householdId: target, role: 'admin', osAccount: 'operator' }, services: api, ledger });
    expect((await cli.run(['backup:run', '--reason', 'scheduled backup', '--operation-key', 'backup-audit'])).exitCode).toBe(0);
    expect(api.auditSuccess).toHaveBeenCalledWith('backup:run', target, 'scheduled backup', 'backup-audit', 'operator');
    expect(order).toEqual(['audit', 'ledger']);
  });

  test('enforces isolated restore side-effect shutdown at the runtime boundary', () => {
    expect(isolatedRuntimePolicy({ HOME_HEALTH_ISOLATED_RESTORE: '1', HOME_HEALTH_PROVIDER_MODULE: 'unsafe-provider' })).toEqual({ isolated: true, providersEnabled: false, workerEnabled: false, remindersEnabled: false, webPushEnabled: false });
    expect(() => assertWorkerAllowed({ HOME_HEALTH_ISOLATED_RESTORE: '1' })).toThrow('ISOLATED_RESTORE_WORKER_DISABLED');
    expect(() => assertWorkerAllowed({})).not.toThrow();
  });

  test('keeps reminder and web push runtimes disabled in normal v1 operation', () => {
    expect(isolatedRuntimePolicy({})).toEqual({ isolated: false, providersEnabled: true, workerEnabled: true, remindersEnabled: false, webPushEnabled: false });
  });
});
