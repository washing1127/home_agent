import { Type } from '@sinclair/typebox';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { ProviderRegistry, ProviderRouter, type ProviderResult } from '@home-health/application';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';

let context: TestDatabaseContext, database: Database;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });

test('真实 PostgreSQL 为同实例重试和备用切换分别持久化费用审计', async () => {
  const { household } = await createFictionalHousehold(database); const registry = await makeRegistry(2);
  const router = new ProviderRouter({ registry, audit: database.providerCallAudit, sleep: async () => undefined }); let count = 0;
  const result = await router.execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: callContext(household.id, registry.snapshotId), responseSchema: Type.Object({ answer: Type.String() }, { additionalProperties: false }), invoke: async (_provider, _request, attempt) => { count++; return count < 3 ? failure(attempt) : success(attempt); } });
  expect(result.ok).toBe(true);
  const rows = await context.query<{ provider_config_id: string; attempt_no: number; status: string; estimated_cost: string; input_tokens: number }>('SELECT provider_config_id,attempt_no,status,estimated_cost,input_tokens FROM provider_calls ORDER BY attempt_no');
  expect(rows.rows.map(row => ({ attempt: row.attempt_no, status: row.status, cost: row.estimated_cost, tokens: row.input_tokens }))).toEqual([{ attempt: 1, status: 'failed', cost: '0.000001', tokens: 2 }, { attempt: 2, status: 'failed', cost: '0.000001', tokens: 2 }, { attempt: 3, status: 'succeeded', cost: '0.000001', tokens: 2 }]);
  expect(rows.rows[0]!.provider_config_id).toContain('snapshot-pg-'); expect(rows.rows[0]!.provider_config_id).toContain('.primary.'); expect(rows.rows[2]!.provider_config_id).toContain('.backup.');
});

test('取消胜出后忽略 Provider 迟到成功且 CAS 不允许覆盖终态', async () => {
  const { household } = await createFictionalHousehold(database), registry = await makeRegistry(1), controller = new AbortController(); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const router = new ProviderRouter({ registry, audit: database.providerCallAudit });
  const pending = router.execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...callContext(household.id, registry.snapshotId), signal: controller.signal }, responseSchema: Type.Object({ answer: Type.String() }, { additionalProperties: false }), invoke: async (_provider, _request, attempt) => { await gate; return success(attempt); } });
  controller.abort(); const result = await pending; release(); await new Promise(resolve => setTimeout(resolve, 10));
  expect(result).toMatchObject({ ok: false, error: { category: 'cancelled' } });
  const rows = await context.query<{ id: string; status: string; cancellation_requested: boolean }>('SELECT id,status,cancellation_requested FROM provider_calls');
  expect(rows.rows).toHaveLength(1); expect(rows.rows[0]).toMatchObject({ status: 'cancelled', cancellation_requested: true });
  expect(await database.providerCallAudit.finish(rows.rows[0]!.id, { status: 'succeeded', finishedAt: new Date(), durationMs: 1, cancellationRequested: false })).toBe(false);
});

async function makeRegistry(maxAttemptsPerProvider: number) { const registration = { providerType: 'model' as const, adapterName: 'fake-model', adapterVersion: '1', capabilitiesSchema: Type.Object({ supportsAbort: Type.Boolean() }, { additionalProperties: false }), limitsSchema: Type.Object({}, { additionalProperties: false }), requiredSecretSlots: [] as string[], create: () => ({}) }; const instance = (name: string) => ({ instanceName: name, providerType: 'model' as const, adapterName: 'fake-model', enabled: true, serviceOrModel: 'fake-v1', secretRefs: {}, capabilities: { supportsAbort: true }, limits: {} }); return ProviderRegistry.build({ registrations: [registration], instances: [instance('primary'), instance('backup')], routes: { model: { preferred: 'primary', fallbacks: ['backup'], retry: { maxAttemptsPerProvider, baseDelayMs: 0, maxDelayMs: 0 }, circuit: { failureThreshold: 10, cooldownMs: 1000, probeLimit: 1 } } }, secrets: { async getRequired() { throw new Error('not used'); } }, snapshotId: 'snapshot-pg' }); }
function callContext(householdId: string, configSnapshotId: string) { return { householdId, configSnapshotId, purpose: 'integration_test', idempotencyKey: 'logical-provider-integration', deadlineAt: '2099-01-01T00:00:00.000Z', signal: new AbortController().signal, trace: { requestId: 'provider-integration' } }; }
function metadata(attempt: number) { const at = new Date().toISOString(); return { schemaVersion: 1 as const, providerType: 'model' as const, providerInstance: 'fake', serviceOrModel: 'fake-v1', startedAt: at, finishedAt: at, latencyMs: 0, usage: { inputTokens: 2, outputTokens: attempt }, estimatedCost: { amount: '0.000001', currency: 'USD', pricingVersion: 'fake-pricing-v1' } }; }
function failure(attempt: number): ProviderResult<{ answer: string }> { return { ok: false, error: { category: 'network', code: 'fake_network', retryable: true, switchProviderAllowed: true, safeMessage: 'network failed' }, metadata: metadata(attempt) }; }
function success(attempt: number): ProviderResult<{ answer: string }> { return { ok: true, value: { answer: 'ok' }, metadata: metadata(attempt) }; }
