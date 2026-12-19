import { Type } from '@sinclair/typebox';
import type { ModelProvider } from '../../src/providers/types';
import type { FakeModelProvider } from '../../../infrastructure/src/providers/fake';
import { ProviderRegistry, ProviderRouter } from '../../src/providers';
import { ModelTurnEngine } from '../../src/agent/model-turn-engine';

export async function evaluationEngine(provider: ModelProvider | FakeModelProvider) {
  const registry = await ProviderRegistry.build({ registrations: [{ providerType: 'model', adapterName: 'fake-model', adapterVersion: '1', capabilitiesSchema: Type.Object({}, { additionalProperties: false }), limitsSchema: Type.Object({}, { additionalProperties: false }), requiredSecretSlots: [], create: () => provider }], instances: [{ instanceName: 'fake', providerType: 'model', adapterName: 'fake-model', enabled: true, serviceOrModel: 'fake-v1', secretRefs: {}, capabilities: {}, limits: {} }], routes: { model: { preferred: 'fake', fallbacks: [], retry: { maxAttemptsPerProvider: 1, baseDelayMs: 1, maxDelayMs: 1 }, circuit: { failureThreshold: 3, cooldownMs: 10, probeLimit: 1 } } }, secrets: { async getRequired() { throw new Error('No secrets'); } } });
  const router = new ProviderRouter({ registry, audit: { async begin(input) { return input.callId; }, async finish() { return true; } } });
  return new ModelTurnEngine(router, {
    async begin() { return 'test-model-call'; },
    async finish() {},
  });
}
