import { Type } from '@sinclair/typebox';
import { expect, test, vi } from 'vitest';
import {
  ProviderRegistry,
  ProviderRouter,
  RoutedAttachmentContentProviders,
  RoutedSummaryModel,
  type ProviderCallAuditStore,
  type ProviderResult,
} from '../src';

const householdId = '10000000-0000-7000-8000-000000000001';
const taskRecordId = '10000000-0000-7000-8000-000000000002';
const attachmentId = '10000000-0000-7000-8000-000000000003';
const sha256 = 'a'.repeat(64);
const execution = {
  householdId,
  taskRecordId,
  attempt: 2,
  deadline: new Date('2099-01-01T00:00:00Z'),
  signal: new AbortController().signal,
  requestOrdinal: 1,
};

test('attachment adapter routes temporary failure to fallback with one logical idempotency key and audits task', async () => {
  const calls: string[] = [];
  const primary = adapter('document', 'primary', async (_request, _file, context) => {
    calls.push(context!.idempotencyKey);
    return failure('network', 'temporary');
  });
  const backup = adapter('document', 'backup', async (_request, _file, context) => {
    calls.push(context!.idempotencyKey);
    return success({ inputSha256: sha256, text: '虚构内容', warnings: [], pageNo: 1 }, 'document', 'backup');
  });
  const audit = memoryAudit();
  const registry = await registryFor('document', [primary, backup]);
  const routed = new RoutedAttachmentContentProviders(new ProviderRouter({ registry, audit, sleep: async () => undefined }), registry.snapshotId);
  const result = await routed.analyzeDocument(
    { attachmentId, processingVersion: 1, partNo: 1, partCount: 1 },
    file(),
    execution,
  );

  expect(result).toMatchObject({ value: { inputSha256: sha256, text: '虚构内容' }, providerCallId: expect.any(String) });
  expect(calls).toHaveLength(2);
  expect(new Set(calls).size).toBe(1);
  expect(audit.rows).toHaveLength(2);
  expect(audit.rows.every(row => row.taskRecordId === taskRecordId)).toBe(true);
});

test('summary adapter passes cancellation and deadline through ProviderRouter and audits the task', async () => {
  const generate = vi.fn(async () => success({ schemaVersion: 1, topics: [] }, 'model', 'summary'));
  const audit = memoryAudit();
  const registry = await registryFor('model', [adapter('model', 'summary', generate)]);
  const model = new RoutedSummaryModel(new ProviderRouter({ registry, audit }), registry.snapshotId, 'summary-v1');
  const value = await model.generate({ schemaVersion: 1, messages: [], members: [], dependencies: [] }, execution);

  expect(value).toEqual({ schemaVersion: 1, topics: [] });
  expect(generate).toHaveBeenCalledOnce();
  expect(audit.rows[0]).toMatchObject({ taskRecordId, purpose: 'summary.generate' });
});

test('summary adapter derives idempotency keys from stable chunk ordinal and canonical request content', async () => {
  const keys: string[] = [];
  const generate = vi.fn(async (_request, context) => {
    keys.push(context!.idempotencyKey);
    return success({ schemaVersion: 1, topics: [] }, 'model', 'summary');
  });
  const registry = await registryFor('model', [adapter('model', 'summary', generate)]);
  const model = new RoutedSummaryModel(new ProviderRouter({ registry, audit: memoryAudit() }), registry.snapshotId, 'summary-v1');
  const firstRequest = { schemaVersion: 1 as const, messages: [{ messageRef: 'message-1-part-1', text: '虚构内容 A', sourceRefs: ['evidence-1'], part: 1, totalParts: 1 }], members: [], dependencies: [] };
  const reorderedRequest = { dependencies: [], members: [], messages: [{ totalParts: 1, part: 1, sourceRefs: ['evidence-1'], text: '虚构内容 A', messageRef: 'message-1-part-1' }], schemaVersion: 1 as const };
  const differentRequest = { ...firstRequest, messages: [{ ...firstRequest.messages[0]!, text: '虚构内容 B' }] };

  await model.generate(firstRequest, { ...execution, requestOrdinal: 1 });
  await model.generate(reorderedRequest, { ...execution, taskRecordId: '10000000-0000-7000-8000-000000000099', attempt: 3, requestOrdinal: 1 });
  await model.generate(differentRequest, { ...execution, requestOrdinal: 1 });
  await model.generate(firstRequest, { ...execution, requestOrdinal: 2 });

  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(keys[3]).not.toBe(keys[0]);
  expect(keys[0]).toMatch(/^summary-v1:1:[a-f0-9]{64}$/);
  expect(keys.every(key => !key.includes(taskRecordId) && !key.includes(':2:summary:'))).toBe(true);
});

type Kind = 'model' | 'document';
type FakeInvoke = (request: unknown, fileOrContext: unknown, context?: { idempotencyKey: string }) => Promise<ProviderResult<unknown>>;
function adapter(kind: Kind, name: string, invoke: FakeInvoke) {
  return {
    registration: {
      providerType: kind,
      adapterName: `fake-${kind}-${name}`,
      adapterVersion: '1',
      capabilitiesSchema: Type.Object({}, { additionalProperties: false }),
      limitsSchema: Type.Object({}, { additionalProperties: false }),
      requiredSecretSlots: [],
      create: async () => ({ invoke }),
    },
    instance: { instanceName: name, providerType: kind, adapterName: `fake-${kind}-${name}`, enabled: true, serviceOrModel: `${name}-v1`, secretRefs: {}, capabilities: {}, limits: {} },
  };
}
async function registryFor(kind: Kind, values: ReturnType<typeof adapter>[]) {
  return ProviderRegistry.build({
    registrations: values.map(value => value.registration),
    instances: values.map(value => value.instance),
    routes: { [kind]: { preferred: values[0]!.instance.instanceName, fallbacks: values.slice(1).map(value => value.instance.instanceName), retry: { maxAttemptsPerProvider: 1, baseDelayMs: 1, maxDelayMs: 1 }, circuit: { failureThreshold: 2, cooldownMs: 1000, probeLimit: 1 } } },
    secrets: { async getRequired() { throw new Error('unused'); } },
    snapshotId: 'phase9-test',
  });
}
function file() { return { objectId: attachmentId, mediaType: 'application/pdf', sizeBytes: 1, sha256, async openStream() { return (async function* () { yield new Uint8Array([1]); })(); } }; }
function metadata(kind: Kind, instance: string) { return { schemaVersion: 1 as const, providerType: kind, providerInstance: instance, serviceOrModel: `${instance}-v1`, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), latencyMs: 0 }; }
function success<T>(value: T, kind: Kind, instance: string): ProviderResult<T> { return { ok: true, value, metadata: metadata(kind, instance) }; }
function failure(category: 'network', code: string): ProviderResult<never> { return { ok: false, error: { category, code, retryable: true, switchProviderAllowed: true, safeMessage: 'temporary' }, metadata: metadata('document', 'primary') }; }
type AuditRow = Parameters<ProviderCallAuditStore['begin']>[0] & Record<string, unknown>;
function memoryAudit(): ProviderCallAuditStore & { rows: AuditRow[] } { const rows: AuditRow[] = []; return { rows, async begin(input) { rows.push({ ...input, status: 'running' }); return input.callId; }, async finish(callId, terminal) { const row = rows.find(item => item.callId === callId); if (!row) return false; Object.assign(row, terminal); return true; } }; }
