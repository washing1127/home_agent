import { expect, test } from 'vitest';
import { Type } from '@sinclair/typebox';
import { ProviderRegistry, ProviderRouter } from '../src/providers';
import { FakeModelProvider, FakeProgram } from '../../infrastructure/src/providers/fake';
import { runContext } from './support/agent';
import { MODEL_TURN_PROTOCOL } from '../../contracts/src/model-turn';
import type { ModelTurnRequest } from '../src/agent/types';
const response = { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'final_response', message: { text: '虚构回复', evidenceRefs: [], receiptRefs: [] } };
const request: ModelTurnRequest = { protocol: MODEL_TURN_PROTOCOL, purpose: 'decide_next_step', messages: [], members: [], pendingConfirmations: [], availableTools: [], availableActions: [], priorReceipts: [], toolResults: [] };
async function engine(program: FakeProgram) {
  const provider = new FakeModelProvider(program);
  const registry = await ProviderRegistry.build({ registrations: [{ providerType: 'model', adapterName: 'fake-model', adapterVersion: '1', capabilitiesSchema: Type.Object({}, { additionalProperties: false }), limitsSchema: Type.Object({}, { additionalProperties: false }), requiredSecretSlots: [], create: () => provider }], instances: [{ instanceName: 'fake', providerType: 'model', adapterName: 'fake-model', enabled: true, serviceOrModel: 'fake-v1', secretRefs: {}, capabilities: {}, limits: {} }], routes: { model: { preferred: 'fake', fallbacks: [], retry: { maxAttemptsPerProvider: 1, baseDelayMs: 1, maxDelayMs: 1 }, circuit: { failureThreshold: 3, cooldownMs: 10, probeLimit: 1 } } }, secrets: { async getRequired() { throw new Error('No secrets'); } } });
  const router = new ProviderRouter({ registry, audit: { async begin(input) { return input.callId; }, async finish() { return true; } } });
  const path = '../src/agent/model-turn-engine'; const runtime = await import(path).catch(() => undefined) as typeof import('../src/agent/model-turn-engine') | undefined;
  expect(runtime, 'ModelTurnEngine must exist').toBeDefined();
  return new runtime!.ModelTurnEngine(router, { async begin() { return 'test-model-call'; }, async finish() {} });
}
test('引擎通过现有Provider路由调用并严格解析三选一输出', async () => {
  const program = new FakeProgram([{ kind: 'success', value: { output: JSON.stringify(response) } }]); const model = await engine(program);
  expect(await model.invoke(runContext(), request, 1)).toEqual(response); expect(program.calls[0]?.operation).toBe('decideNextStep');
});
test('决定阶段不转发文本，最终用途拒绝混合或非final_response输出', async () => {
  const program = new FakeProgram([{ kind: 'success', value: { output: JSON.stringify({ ...response, operatorMemberId: 'forged' }) } }]); const model = await engine(program);
  await expect(model.invoke(runContext(), request, 1)).rejects.toMatchObject({ category: 'protocol' });
});

test('模型调用为每个Provider尝试保存关联审计，包含最终类型', async () => {
  const program = new FakeProgram([{ kind: 'success', value: { output: JSON.stringify(response) } }]);
  const model = await engine(program); const calls: string[] = [];
  model.audit = { async begin(_run, providerCallId, turn) { calls.push(`begin:${turn}:${providerCallId.length}`); return 'model-call'; }, async finish(_run, id, kind) { calls.push(`finish:${id}:${kind}`); } };
  await model.invoke(runContext(), request, 1);
  expect(calls[0]).toBe('begin:1:36'); expect(calls[1]).toBe('finish:model-call:final_response');
});

test('R2 非法proposal在严格验证失败前交给持久审计钩子', async () => {
  const raw = { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: [{ action: 'health_event.record', operatorMemberId: 'forged' }] };
  const model = await engine(new FakeProgram([{ kind: 'success', value: { output: JSON.stringify(raw) } }])); const outputs: unknown[] = [];
  await expect(model.invoke(runContext(), request, 1, undefined, async value => { outputs.push(value); })).rejects.toMatchObject({ category: 'protocol' });
  expect(outputs).toEqual([raw]);
});
