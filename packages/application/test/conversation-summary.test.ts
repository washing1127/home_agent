import { Type } from '@sinclair/typebox';
import { expect, test } from 'vitest';
import { ProviderRegistry } from '../src/providers/registry';
import { ProviderRouter } from '../src/providers/router';
import type { ModelRequest, ProviderAttemptContext, ProviderCallAuditStore, ProviderResult, ModelResponse } from '../src/providers/types';
import { RoutedConversationSummarizer, type ConversationSummaryInput } from '../src/agent/conversation-summary';

const input: ConversationSummaryInput = {
  householdId: 'household-a', conversationId: 'conversation-a', timezone: 'Asia/Shanghai',
  messages: [
    { id: 'm1', role: 'user', text: '昨天练了腿，重量 20 公斤。', createdAt: '2026-12-06T15:59:00Z' },
    { id: 'm2', role: 'assistant', text: '你说的是体重吗？', createdAt: '2026-12-06T15:59:01Z' },
    { id: 'm3', role: 'user', text: '不是，是哑铃重量。', createdAt: '2026-12-06T16:01:00Z' },
  ],
};
const execution = () => ({ runId: 'run-a', signal: new AbortController().signal, deadlineAt: new Date(Date.now() + 60_000) });
const summaryText = '用户澄清 20 公斤指哑铃重量，不是体重。正在讨论腿部训练。';

test('摘要使用独立 system 指令，保留原话、角色和绝对时间，并审计为上下文摘要', async () => {
  const fake = await setup();
  const result = await fake.summarizer.summarize(input, execution());
  expect(result.status).toBe('generated');
  if (result.status !== 'generated') throw new Error('summary missing');
  expect(result.summary).toMatchObject({ text: summaryText, sourceMessageIds: ['m1', 'm2', 'm3'], coveredThroughMessageId: 'm3', incomplete: false });
  const sent = JSON.parse(fake.calls[0]!.request.input) as { messages: unknown[]; timezone: string; sourceDates: { messageId: string; localDate: string }[] };
  expect(sent.messages).toEqual(input.messages);
  expect(sent.timezone).toBe('Asia/Shanghai');
  expect(sent.sourceDates).toEqual([{ messageId: 'm1', localDate: '2026-12-06' }, { messageId: 'm2', localDate: '2026-12-06' }, { messageId: 'm3', localDate: '2026-12-07' }]);
  expect(fake.calls[0]!.request.systemPrompt).toContain('用户更正');
  expect(fake.calls[0]!.request.systemPrompt).toContain('不代表正式健康事实');
  expect(fake.auditRows[0]).toMatchObject({ householdId: 'household-a', runId: 'run-a', purpose: 'conversation.context_summary' });
  expect(Date.parse(fake.calls[0]!.context.deadlineAt) - Date.now()).toBeLessThanOrEqual(10_000);
});

test('同一输入重试复用摘要；原话、时区、家庭或会话变化不得复用', async () => {
  const fake = await setup();
  const first = await fake.summarizer.summarize(input, execution());
  if (first.status !== 'generated') throw new Error('summary missing');
  expect((await fake.summarizer.summarize(structuredClone(input), execution(), first.summary)).status).toBe('reused');
  expect(fake.calls).toHaveLength(1);
  for (const changed of [
    { ...input, householdId: 'household-b' }, { ...input, conversationId: 'conversation-b' },
    { ...input, timezone: 'UTC' }, { ...input, messages: [{ ...input.messages[0]!, text: '不是，是 25 公斤。' }] },
  ]) expect((await fake.summarizer.summarize(changed, execution(), first.summary)).status).toBe('generated');
  expect(fake.calls).toHaveLength(5);
});

test('合并旧摘要与新增原话，来源列表只记本批，保留不完整标记', async () => {
  const fake = await setup();
  const first = await fake.summarizer.summarize({ ...input, incomplete: true }, execution());
  if (first.status !== 'generated') throw new Error('summary missing');
  const next = await fake.summarizer.summarize({ ...input, previousSummary: first.summary, messages: [{ id: 'm4', role: 'user', text: '刚才说错了，是 22 公斤。' }] }, execution());
  expect(next).toMatchObject({ status: 'generated', summary: { sourceMessageIds: ['m4'], coveredThroughMessageId: 'm4', incomplete: true } });
  const sent = JSON.parse(fake.calls[1]!.request.input);
  expect(sent.previousSummary).toEqual({text: summaryText, incomplete: true});
  expect(sent.messages).toMatchObject([{ text: '刚才说错了，是 22 公斤。' }]);
  expect(fake.calls[1]!.request.input).not.toContain(first.summary.fingerprint);
  expect(first.summary.sourceMessageIds).toEqual(['m1','m2','m3']);
});

test('Provider 失败或非摘要动作输出只降级，不产生动作或虚构摘要', async () => {
  const failed = await setup('failure');
  expect(await failed.summarizer.summarize(input, execution())).toMatchObject({ status: 'unavailable' });
  const malformed = await setup('action');
  expect(await malformed.summarizer.summarize(input, execution())).toMatchObject({ status: 'unavailable' });
});

test('输入和输出都按 UTF8 字节设上限，不截断原话冒充完整摘要', async () => {
  const fake = await setup();
  expect(await fake.summarizer.summarize({ ...input, messages: [{ id: 'm1', role: 'user', text: '重'.repeat(20_000) }] }, execution())).toMatchObject({ status: 'unavailable', reason: 'input_too_large' });
  expect(fake.calls).toHaveLength(0);
  const oversized = await setup('long');
  expect(await oversized.summarizer.summarize(input, execution())).toMatchObject({ status: 'unavailable' });
});

test('取消不吞掉，空输入不调用模型', async () => {
  const fake = await setup();
  expect(await fake.summarizer.summarize({ ...input, messages: [] }, execution())).toEqual({ status: 'empty' });
  const controller = new AbortController(); controller.abort();
  await expect(fake.summarizer.summarize(input, { ...execution(), signal: controller.signal })).rejects.toMatchObject({ code: 'RUN_CANCELLED' });
  expect(fake.calls).toHaveLength(0);
});

test('过期运行不请求 Provider，摘要失败不返回旧缓存冒充本批结果', async () => {
  const fake = await setup();
  expect(await fake.summarizer.summarize(input, { ...execution(), deadlineAt: new Date(Date.now() - 1) })).toMatchObject({ status: 'unavailable' });
  expect(fake.calls).toHaveLength(0);
  const first = await fake.summarizer.summarize(input, execution());
  if (first.status !== 'generated') throw new Error('summary missing');
  const offline = await setup('failure');
  expect(await offline.summarizer.summarize({ ...input, messages: [{ id: 'm4', role: 'user', text: '更正为 22 公斤' }] }, execution(), first.summary)).toMatchObject({ status: 'unavailable' });
});

async function setup(mode: 'success' | 'failure' | 'action' | 'long' = 'success') {
  const calls: { request: ModelRequest; context: ProviderAttemptContext }[] = [];
  const auditRows: Parameters<ProviderCallAuditStore['begin']>[0][] = [];
  const provider = { providerType: 'model', async composeFinalResponse(request: ModelRequest, context: ProviderAttemptContext): Promise<ProviderResult<ModelResponse>> {
    calls.push({ request, context });
    const metadata = { schemaVersion: 1 as const, providerType: 'model' as const, providerInstance: 'fake-summary', serviceOrModel: 'fake', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), latencyMs: 0 };
    if (mode === 'failure') return { ok: false, error: { code: 'offline', category: 'network', retryable: false, switchProviderAllowed: false, safeMessage: 'offline' }, metadata };
    const value = mode === 'action' ? { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'action_proposals', proposals: [] } : { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: mode === 'long' ? '长'.repeat(2100) : summaryText, evidenceRefs: [], receiptRefs: [] } };
    return { ok: true, value: { output: JSON.stringify(value) }, metadata };
  } };
  const registry = await ProviderRegistry.build({
    registrations: [{ providerType: 'model', adapterName: 'fake-summary', adapterVersion: '1', capabilitiesSchema: Type.Object({}), limitsSchema: Type.Object({}), requiredSecretSlots: [], create: () => provider }],
    instances: [{ instanceName: 'fake-summary', providerType: 'model', adapterName: 'fake-summary', enabled: true, serviceOrModel: 'fake', secretRefs: {}, capabilities: {}, limits: {} }],
    routes: { model: { preferred: 'fake-summary', fallbacks: [], retry: { maxAttemptsPerProvider: 1, baseDelayMs: 1, maxDelayMs: 1 }, circuit: { failureThreshold: 3, cooldownMs: 1000, probeLimit: 1 } } },
    secrets: { async getRequired() { throw new Error('no secrets'); } }, snapshotId: 'test-summary',
  });
  return { calls, auditRows, summarizer: new RoutedConversationSummarizer(new ProviderRouter({ registry, audit: { async begin(row) { auditRows.push(row); return row.callId; }, async finish() { return true; } } })) };
}
