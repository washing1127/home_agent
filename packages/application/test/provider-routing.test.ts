import { Type } from '@sinclair/typebox';
import { describe, expect, test, vi } from 'vitest';

import { ProviderRegistry, ProviderRouter, type ProviderCallAuditStore, type ProviderResult } from '../src/providers/index';

const responseSchema = Type.Object({ answer: Type.String() }, { additionalProperties: false });
const baseConfig = { instanceName: 'primary', providerType: 'model' as const, adapterName: 'fake-model', enabled: true, serviceOrModel: 'fake-v1', secretRefs: {}, capabilities: { supportsAbort: true }, limits: {} };
const context = { householdId: '018f0000-0000-7000-8000-000000000001', configSnapshotId: 'snapshot-a', purpose: 'test', idempotencyKey: 'logical-provider-call-1', deadlineAt: '2099-01-01T00:00:00.000Z', signal: new AbortController().signal, trace: { requestId: 'request-1' } };

describe('ProviderRegistry', () => {
  test('strictly rejects unknown adapters, wrong route types, capabilities and missing secrets', async () => {
    await expect(ProviderRegistry.build({ registrations: [], instances: [baseConfig], routes: { model: route('primary') }, secrets: secretResolver({}) })).rejects.toMatchObject({ code: 'PROVIDER_ADAPTER_UNKNOWN' });
    const registration = fakeRegistration();
    await expect(ProviderRegistry.build({ registrations: [registration], instances: [{ ...baseConfig, capabilities: { supportsAbort: 'yes' } }], routes: { model: route('primary') }, secrets: secretResolver({}) })).rejects.toMatchObject({ code: 'PROVIDER_CONFIG_INVALID' });
    await expect(ProviderRegistry.build({ registrations: [{ ...registration, requiredSecretSlots: ['credential'] }], instances: [baseConfig], routes: { model: route('primary') }, secrets: secretResolver({}) })).rejects.toMatchObject({ code: 'PROVIDER_SECRET_INVALID' });
  });
});

describe('ProviderRouter', () => {
  test('passes the strictly validated request to the adapter boundary', async () => {
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig], routes: { model: route('primary') }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const request = { prompt: 'synthetic' }; let received: unknown;
    const result = await new ProviderRouter({ registry, audit: memoryAudit() }).execute({ providerType: 'model', request, requestSchema: Type.Object({ prompt: Type.String() }, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId }, responseSchema, invoke: async (_provider, validatedRequest, attempt) => { received = validatedRequest; return succeeded(attempt); } });
    expect(result.ok).toBe(true); expect(received).toEqual(request);
  });

  test('rejects an invalid request before audit or invocation', async () => {
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig], routes: { model: route('primary') }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const audit = memoryAudit(), invoke = vi.fn(async (_p, _request, attempt: number) => succeeded(attempt));
    const result = await new ProviderRouter({ registry, audit }).execute({ providerType: 'model', request: { unexpected: true }, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId }, responseSchema, invoke });
    expect(result).toMatchObject({ ok: false, error: { category: 'invalid_request' } }); expect(invoke).not.toHaveBeenCalled(); expect(audit.rows).toHaveLength(0);
  });

  test('reuses the logical idempotency key across attempts and stops before sleeping past deadline', async () => {
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig], routes: { model: { ...route('primary'), retry: { maxAttemptsPerProvider: 2, baseDelayMs: 10_000, maxDelayMs: 10_000 } } }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const audit = memoryAudit(), sleep = vi.fn(async () => undefined), keys: string[] = [];
    const result = await new ProviderRouter({ registry, audit, sleep, now: () => new Date('2026-01-01T00:00:00.000Z') }).execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId, deadlineAt: '2026-01-01T00:00:01.000Z' }, responseSchema, invoke: async (_p, _request, attempt, _signal, attemptContext) => { keys.push(attemptContext.idempotencyKey); return failed('network', attempt); } });
    expect(result).toMatchObject({ ok: false, error: { category: 'timeout' } }); expect(keys).toEqual(['logical-provider-call-1']); expect(sleep).not.toHaveBeenCalled();
  });

  test('does not invoke after cancellation wins while audit begin is in progress', async () => {
    const controller = new AbortController();
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig], routes: { model: route('primary') }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const audit = memoryAudit(); const originalBegin = audit.begin.bind(audit);
    audit.begin = async input => { const id = await originalBegin(input); controller.abort(); return id; };
    const invoke = vi.fn(async (_p, _request, attempt: number) => succeeded(attempt));
    const result = await new ProviderRouter({ registry, audit }).execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId, signal: controller.signal }, responseSchema, invoke });
    expect(result).toMatchObject({ ok: false, error: { category: 'cancelled' } }); expect(invoke).not.toHaveBeenCalled(); expect(audit.rows[0]?.status).toBe('cancelled');
  });

  test('filters capability mismatches before creating an audit attempt', async () => {
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig], routes: { model: route('primary') }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const audit = memoryAudit(), invoke = vi.fn(async (_p, _request, attempt: number) => succeeded(attempt));
    const result = await new ProviderRouter({ registry, audit }).execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId }, requiredCapabilities: { supportsImages: true }, responseSchema, invoke });
    expect(result).toMatchObject({ ok: false, error: { code: 'provider_unavailable' } }); expect(invoke).not.toHaveBeenCalled(); expect(audit.rows).toHaveLength(0);
  });

  test('rejects an invalid complete Provider envelope', async () => {
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig], routes: { model: route('primary') }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const audit = memoryAudit();
    const result = await new ProviderRouter({ registry, audit }).execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId }, responseSchema, invoke: async () => ({ ...succeeded(1), metadata: { ...metadata('fake'), usage: { rawBody: 'SECRET_CANARY' } } } as unknown as ProviderResult<{ answer: string }>) });
    expect(result).toMatchObject({ ok: false, error: { category: 'invalid_response' } }); expect(JSON.stringify(audit.rows)).not.toContain('SECRET_CANARY');
  });

  test.each(['network', 'timeout', 'rate_limited', 'service_unavailable'] as const)('switches on %s and audits every attempt', async category => {
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig, { ...baseConfig, instanceName: 'backup' }], routes: { model: route('primary', ['backup']) }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const audit = memoryAudit();
    const router = new ProviderRouter({ registry, audit, sleep: async () => undefined, now: () => new Date('2026-01-01T00:00:00Z') });
    let calls = 0;
    const result = await router.execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId }, responseSchema, invoke: async (_provider, _request, attempt) => ++calls === 1 ? failed(category, attempt) : succeeded(attempt) });
    expect(result.ok).toBe(true);
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows.map(row => row.instanceName)).toEqual(['primary', 'backup']);
  });

  test.each(['invalid_request', 'authentication', 'quota_exhausted', 'content_rejected', 'invalid_response', 'result_unknown', 'internal_adapter_error'] as const)('does not switch on %s', async category => {
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig, { ...baseConfig, instanceName: 'backup' }], routes: { model: route('primary', ['backup']) }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const audit = memoryAudit();
    const invoke = vi.fn(async (_p, _request, attempt: number) => failed(category, attempt));
    const result = await new ProviderRouter({ registry, audit }).execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId }, responseSchema, invoke });
    expect(result.ok).toBe(false); expect(invoke).toHaveBeenCalledTimes(1); expect(audit.rows).toHaveLength(1);
  });

  test('cancellation wins and a late success cannot overwrite the cancelled audit row', async () => {
    const controller = new AbortController();
    const registry = await ProviderRegistry.build({ registrations: [fakeRegistration()], instances: [baseConfig], routes: { model: route('primary') }, secrets: secretResolver({}), snapshotId: 'snapshot-a' });
    const audit = memoryAudit();
    let release!: () => void;
    const late = new Promise<void>(resolve => { release = resolve; });
    const promise = new ProviderRouter({ registry, audit }).execute({ providerType: 'model', request: {}, requestSchema: Type.Object({}, { additionalProperties: false }), context: { ...context, configSnapshotId: registry.snapshotId, signal: controller.signal }, responseSchema, invoke: async (_p, _request, attempt) => { await late; return succeeded(attempt); } });
    controller.abort();
    const result = await promise;
    release(); await Promise.resolve();
    expect(result).toMatchObject({ ok: false, error: { category: 'cancelled' } });
    expect(audit.rows[0]?.status).toBe('cancelled');
  });
});

function route(preferred: string, fallbacks: string[] = []) { return { preferred, fallbacks, retry: { maxAttemptsPerProvider: 1, baseDelayMs: 0, maxDelayMs: 0 }, circuit: { failureThreshold: 2, cooldownMs: 1000, probeLimit: 1 } }; }
function secretResolver(values: Record<string, string>) { return { async getRequired(name: string) { if (!(name in values)) throw new Error('missing'); return { reveal: () => values[name]! }; } }; }
function fakeRegistration() { return { providerType: 'model' as const, adapterName: 'fake-model', adapterVersion: '1', capabilitiesSchema: Type.Object({ supportsAbort: Type.Boolean() }, { additionalProperties: false }), limitsSchema: Type.Object({}, { additionalProperties: false }), requiredSecretSlots: [] as string[], create: () => ({ kind: 'fake' }) }; }
function metadata(instance: string) { return { schemaVersion: 1 as const, providerType: 'model' as const, providerInstance: instance, serviceOrModel: 'fake-v1', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.001Z', latencyMs: 1 }; }
function failed(category: Parameters<typeof failureCategory>[0], attempt: number): ProviderResult<{ answer: string }> { void attempt; return { ok: false, error: { category: failureCategory(category), code: 'fake_error', retryable: true, switchProviderAllowed: true, safeMessage: 'fake failure' }, metadata: metadata('fake') }; }
function failureCategory(category: import('@home-health/contracts').ProviderError['category']) { return category; }
function succeeded(attempt: number): ProviderResult<{ answer: string }> { void attempt; return { ok: true, value: { answer: 'ok' }, metadata: metadata('fake') }; }
type MemoryRow = Record<string, unknown> & { callId: string; status: string; instanceName: string };
function memoryAudit(): ProviderCallAuditStore & { rows: MemoryRow[] } { const rows: MemoryRow[] = []; return { rows, async begin(input) { rows.push({ ...input, status: 'running' }); return input.callId; }, async finish(id, terminal) { const row = rows.find(item => item.callId === id); if (row?.status !== 'running') return false; Object.assign(row, terminal); return true; } }; }
