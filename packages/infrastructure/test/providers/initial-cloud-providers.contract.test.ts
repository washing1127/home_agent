import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { ProviderRegistry, parseHarnessProfile } from '@home-health/application';
import { ModelTurnOutputSchema, parseModelTurnOutput, parseOrThrow } from '../../../contracts/src/index';
import {
  DeepSeekModelProvider,
  DeepSeekVisionProvider,
  DeepSeekDocumentPageProvider,
  SiliconFlowSpeechToTextProvider,
  SiliconFlowTextToSpeechSynthesizer,
  WebPushNotificationProvider,
  createInitialCloudProviderRegistrations,
  webPushTopic,
  CliAttachmentMediaTools,
} from '../../src/providers/cloud/index';

const attempt = (signal = new AbortController().signal) => ({
  householdId: '018f0f4d-7b35-7cc0-9d39-01b718eef001', configSnapshotId: 'test', purpose: 'contract',
  idempotencyKey: 'test-key', deadlineAt: '2099-01-01T00:00:00.000Z', signal,
  trace: { requestId: 'request-1' }, providerCallId: '018f0f4d-7b35-7cc0-9d39-01b718eef002', attemptNo: 1,
});
const secret = { reveal: () => 'test-secret-never-log' };
const response = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...init.headers }, ...init });
const file = (bytes: Uint8Array, mediaType: string) => ({ objectId: 'object-1', mediaType, sizeBytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'), async openStream() { return (async function* () { yield bytes; })(); } });

test.each(['decide_next_step', 'compose_final_response'] as const)('model request %s supplies a schema-valid canonical top-level reply example', async operation => {
  let system='';
  const provider=new DeepSeekModelProvider({instanceName:'deepseek-main',model:'deepseek-chat',apiKey:secret,fetch:async(_url,init)=>{system=(JSON.parse(String(init!.body)) as {messages:{content:string}[]}).messages[0]!.content;return response({choices:[{message:{content:'{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","message":{"text":"虚构回复","evidenceRefs":[],"receiptRefs":[]}}'}}]});}});
  await provider.decideNextStep({operation,input:'{}'},attempt());
  const example=system.split('规范输出示例：')[1]?.split('\n')[0];
  expect(example,'model must receive an unambiguous complete protocol envelope').toBeDefined();
  const parsed=parseOrThrow(ModelTurnOutputSchema,JSON.parse(example!));
  expect(parsed.kind).toBe('final_response');expect('message' in parsed).toBe(true);expect('final_response' in parsed).toBe(false);
});

test('DeepSeek model uses bearer authentication, strict JSON output and reports token usage', async () => {
  const output = '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","message":{"text":"回复","evidenceRefs":[],"receiptRefs":[]}}';
  const fetcher = vi.fn(async (...args: [string | URL | Request, RequestInit?]) => { void args; return response({ id: 'req-model', choices: [{ message: { content: output } }], usage: { prompt_tokens: 12, completion_tokens: 7, prompt_cache_hit_tokens: 3 } }); });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: fetcher });
  const result = await provider.composeFinalResponse({ operation: 'compose_final_response', input: '{"protocol":"test"}' }, attempt());
  expect(result).toMatchObject({ ok: true, value: { output, structured: { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response' } }, metadata: { providerRequestId: 'req-model', usage: { inputTokens: 12, outputTokens: 7, cachedInputTokens: 3 } } });
  const [, init] = fetcher.mock.calls[0]!; const headers = new Headers(init!.headers); const sent = JSON.parse(String(init!.body));
  expect(headers.get('authorization')).toBe('Bearer test-secret-never-log');
  expect(sent).toMatchObject({ model: 'deepseek-chat', response_format: { type: 'json_object' } });
  expect(JSON.stringify(result)).not.toContain('test-secret-never-log');
});

test('DeepSeek decision and final prompts are Chinese while protocol keys remain stable', async () => {
  const sent: string[] = [];
  const fetcher = async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body)) as { messages: { role: string; content: string }[] };
    sent.push(body.messages[0]!.content);
    return response({ choices: [{ message: { content: '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","message":{"text":"测试","evidenceRefs":[],"receiptRefs":[]}}' } }] });
  };
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: fetcher });
  await provider.decideNextStep({ operation: 'decide_next_step', input: '{}' }, attempt());
  await provider.composeFinalResponse({ operation: 'compose_final_response', input: '{}' }, attempt());
  expect(sent[0]).toContain('最后一条用户消息');
  expect(sent[0]).toContain('proposalKey');
  expect(sent[1]).toContain('本轮');
  expect(sent[1]).toContain('receiptRefs');
});

test('DeepSeek uses a validated editable decision prompt without losing fixed protocol constraints', async () => {
  let system = '';
  const profile = parseHarnessProfile({ schemaVersion: 1, profileVersion: 'test-1', prompts: { decision: '虚构家庭指令：先处理本轮请求。', finalResponse: '虚构家庭指令：准确回复。' }, context: { sections: [{ name: 'currentMessage', maxTokens: 2048 }, { name: 'members', maxTokens: 1024 }, { name: 'currentReceipts', maxTokens: 2048 }] }, tools: { decision: [], maxCalls: 0 }, limits: { maxInputTokens: 8192, maxTurns: 2 } }, []);
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, harnessProfile: profile, fetch: async (_url, init) => {
    system = (JSON.parse(String(init!.body)) as { messages: { content: string }[] }).messages[0]!.content;
    return response({ choices: [{ message: { content: '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","message":{"text":"测试","evidenceRefs":[],"receiptRefs":[]}}' } }] });
  } });
  await provider.decideNextStep({ operation: 'decide_next_step', input: '{}' }, attempt());
  expect(system).toContain('虚构家庭指令：先处理本轮请求。');
  expect(system).toContain('proposalKey');
});

test('DeepSeek model teaches the action proposal wrapper instead of the available-action descriptor shape', async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const sent = JSON.parse(String(init!.body)) as { messages: Array<{ role: string; content: string }> };
    const system = sent.messages.find(message => message.role === 'system')?.content ?? '';
    const content = system.includes('proposalKey') && system.includes('actionVersion') && system.includes('sourceRefs')
      && system.includes('顶层 proposals 数组') && system.includes('不能增加 action_proposals 包装字段')
      ? '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"action_proposals","proposals":[{"proposalKey":"weight-1","action":"health_event.record","actionVersion":1,"payload":{"relatedMemberRefs":["member-1"],"eventKind":"measurement","occurredAt":{"originalExpression":"today","precision":"day"},"eventState":"occurred","statementKind":"self_report","detailsSchemaVersion":1,"details":{"value":70,"unit":"kg"}},"sourceRefs":["evidence-1"]}]}'
      : '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"action_proposals","action_proposals":{"proposals":[{"proposalKey":"weight-1","action":"health_event.record","actionVersion":1,"payload":{"relatedMemberRefs":["member-1"],"eventKind":"measurement","occurredAt":{"originalExpression":"today","precision":"day"},"eventState":"occurred","statementKind":"self_report","detailsSchemaVersion":1,"details":{"value":70,"unit":"kg"}},"sourceRefs":["evidence-1"]}]}}';
    return response({ choices: [{ message: { content } }] });
  });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: fetcher });
  await expect(provider.decideNextStep({ operation: 'decide_next_step', input: '{"availableActions":[{"name":"health_event.record","version":1}]}' }, attempt())).resolves.toMatchObject({
    ok: true,
    value: { structured: { kind: 'action_proposals', proposals: [{ proposalKey: 'weight-1', action: 'health_event.record', actionVersion: 1, sourceRefs: ['evidence-1'] }] } },
  });
});

test('DeepSeek model treats the final user message as current and records explicit facts before replying', async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const sent = JSON.parse(String(init!.body)) as { messages: Array<{ role: string; content: string }> };
    const system = sent.messages.find(message => message.role === 'system')?.content ?? '';
    const followsCurrentRequest = system.includes('最后一条用户消息是本轮请求')
      && system.includes('本轮明确要求记录')
      && system.includes('先返回 action_proposals');
    const content = followsCurrentRequest
      ? '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"action_proposals","proposals":[{"proposalKey":"weight-1","action":"health_event.record","actionVersion":1,"payload":{"relatedMemberRefs":["member-1"],"eventKind":"measurement","occurredAt":{"originalExpression":"today","precision":"day"},"eventState":"occurred","statementKind":"self_report","detailsSchemaVersion":1,"details":{"value":70,"unit":"kg"}},"sourceRefs":["evidence-3"]}]}'
      : '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","message":{"text":"No changes.","evidenceRefs":["evidence-3"],"receiptRefs":[]}}';
    return response({ choices: [{ message: { content } }] });
  });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: fetcher });
  const input = JSON.stringify({
    messages: [
      { role: 'user', text: 'Reply only: connected', evidenceRef: 'evidence-1' },
      { role: 'assistant', text: 'connected', evidenceRef: 'evidence-2' },
      { role: 'user', text: 'Record my synthetic weight as 70 kg', evidenceRef: 'evidence-3' },
    ],
    availableActions: [{ name: 'health_event.record', version: 1 }],
  });
  await expect(provider.decideNextStep({ operation: 'decide_next_step', input }, attempt())).resolves.toMatchObject({
    ok: true,
    value: { structured: { kind: 'action_proposals', proposals: [{ action: 'health_event.record' }] } },
  });
});

test('DeepSeek model is instructed not to suppress a current fact merely because history contains a similar record', async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const sent = JSON.parse(String(init!.body)) as { messages: Array<{ role: string; content: string }> };
    const system = sent.messages.find(message => message.role === 'system')?.content ?? '';
    const coversEveryCurrentFact = system.includes('本轮每项不同事实都要提出一个 proposal')
      && system.includes('历史消息或检索上下文有相似事实也不能遗漏');
    const proposals = coversEveryCurrentFact
      ? ['measurement', 'sleep', 'diet'].map((eventKind, index) => ({ proposalKey: `fact-${index}`, action: 'health_event.record', actionVersion: 1, payload: { relatedMemberRefs: ['member-1'], eventKind, occurredAt: { originalExpression: 'today', precision: 'day' }, eventState: 'occurred', statementKind: 'self_report', detailsSchemaVersion: 1, details: { text: eventKind } }, sourceRefs: ['evidence-current'] }))
      : [{ proposalKey: 'fact-0', action: 'health_event.record', actionVersion: 1, payload: { relatedMemberRefs: ['member-1'], eventKind: 'measurement', occurredAt: { originalExpression: 'today', precision: 'day' }, eventState: 'occurred', statementKind: 'self_report', detailsSchemaVersion: 1, details: { text: 'measurement' } }, sourceRefs: ['evidence-current'] }];
    return response({ choices: [{ message: { content: JSON.stringify({ protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'action_proposals', proposals }) } }] });
  });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: fetcher });
  const result = await provider.decideNextStep({ operation: 'decide_next_step', input: JSON.stringify({ messages: [{ role: 'user', text: 'Earlier breakfast was an egg', evidenceRef: 'evidence-old' }, { role: 'user', text: 'Today record weight, sleep, and an egg breakfast', evidenceRef: 'evidence-current' }], retrievedContext: [{ category: 'diet', text: 'egg breakfast' }], availableActions: [{ name: 'health_event.record', version: 1 }] }) }, attempt());

  expect(result).toMatchObject({ ok: true, value: { structured: { kind: 'action_proposals', proposals: [{ payload: { eventKind: 'measurement' } }, { payload: { eventKind: 'sleep' } }, { payload: { eventKind: 'diet' } }] } } });
});

test('DeepSeek final composition summarizes receipts without proposing actions again', async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const sent = JSON.parse(String(init!.body)) as { messages: Array<{ role: string; content: string }> };
    const system = sent.messages.find(message => message.role === 'system')?.content ?? '';
    const composesOnly = system.includes('kind="final_response"')
      && system.includes('本轮可信回执的真实状态')
      && system.includes('message.text 不得暴露回执标识、内部状态枚举值或 Provider 连接状态')
      && !system.includes('本轮明确要求记录');
    const content = composesOnly
      ? '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","message":{"text":"Weight needs confirmation; sleep and breakfast were recorded.","evidenceRefs":[],"receiptRefs":["receipt-1","receipt-2","receipt-3"]}}'
      : '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"action_proposals","proposals":[]}';
    return response({ choices: [{ message: { content } }] });
  });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: fetcher });
  await expect(provider.composeFinalResponse({ operation: 'compose_final_response', input: '{"priorReceipts":[{"receiptRef":"receipt-1"},{"receiptRef":"receipt-2"},{"receiptRef":"receipt-3"}]}' }, attempt())).resolves.toMatchObject({
    ok: true,
    value: { structured: { kind: 'final_response', message: { text: 'Weight needs confirmation; sleep and breakfast were recorded.', receiptRefs: ['receipt-1', 'receipt-2', 'receipt-3'] } } },
  });
});

test('DeepSeek model exposes generic JSON invocation for routed summaries', async () => {
  const fetcher = vi.fn(async (...args: [string | URL | Request, RequestInit?]) => { void args; return response({ choices: [{ message: { content: '{"title":"一周摘要","body":"情况稳定","sourceRefs":[]}' } }] }); });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: fetcher });
  await expect(provider.invoke({ messages: [], members: [], dependencies: [] }, attempt())).resolves.toMatchObject({ ok: true, value: { title: '一周摘要', body: '情况稳定', sourceRefs: [] } });
});

test('DeepSeek model rejects JSON that does not match the versioned ModelTurn protocol', async () => {
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ choices: [{ message: { content: '{}' } }] }) });
  await expect(provider.decideNextStep({ operation: 'decide_next_step', input: '{}' }, attempt())).resolves.toMatchObject({ ok: false, error: { category: 'invalid_response', retryable: true, switchProviderAllowed: false } });
});

test('DeepSeek maps retryable and terminal HTTP errors without leaking supplier response bodies', async () => {
  for (const [status, category, switchProviderAllowed] of [[429, 'rate_limited', true], [401, 'authentication', false], [400, 'invalid_request', false]] as const) {
    const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ error: { message: `secret body ${status}` } }, { status }) });
    const result = await provider.decideNextStep({ operation: 'decide_next_step', input: '{}' }, attempt());
    expect(result).toMatchObject({ ok: false, error: { category, switchProviderAllowed, providerStatus: status } });
    expect(JSON.stringify(result)).not.toContain('secret body');
  }
});

test('local media limits are terminal input errors and never permit provider switching', async () => {
  const provider = new DeepSeekVisionProvider({ instanceName: 'deepseek-vision', model: 'deepseek-flash', apiKey: secret, maxImageBytes: 1, fetch: async () => { throw new Error('must not fetch'); } });
  await expect(provider.invoke({ attachmentId: '018f0f4d-7b35-7cc0-9d39-01b718eef003', processingVersion: 1, partNo: 1, partCount: 1 }, file(new Uint8Array([1, 2]), 'image/png'), attempt())).resolves.toMatchObject({ ok: false, error: { category: 'invalid_request', retryable: false, switchProviderAllowed: false } });
});

test('DeepSeek vision sends only supported image bytes and binds the source hash', async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const fetcher = vi.fn(async (...args: [string | URL | Request, RequestInit?]) => { void args; return response({ id: 'req-vision', choices: [{ message: { content: '体检单图片文字' } }], usage: { prompt_tokens: 8, completion_tokens: 2 } }); });
  const provider = new DeepSeekVisionProvider({ instanceName: 'deepseek-vision', model: 'deepseek-flash', apiKey: secret, fetch: fetcher });
  const result = await provider.invoke({ attachmentId: '018f0f4d-7b35-7cc0-9d39-01b718eef003', processingVersion: 1, partNo: 1, partCount: 2 }, file(bytes, 'image/jpeg'), attempt());
  expect(result).toMatchObject({ ok: true, value: { inputSha256: file(bytes, 'image/jpeg').sha256, text: '体检单图片文字', warnings: [], region: { x: 0, y: 0, width: 1, height: 1 } } });
  expect(String(fetcher.mock.calls[0]![1]!.body)).toContain('data:image/jpeg;base64,/9j/2Q==');
  await expect(provider.invoke({ attachmentId: '018f0f4d-7b35-7cc0-9d39-01b718eef003', processingVersion: 1, partNo: 1, partCount: 1 }, file(new Uint8Array([1]), 'application/pdf'), attempt())).resolves.toMatchObject({ ok: false, error: { category: 'invalid_request' } });
});

test('PDF pages are analyzed as images while preserving the page number', async () => {
  const page = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const provider = new DeepSeekDocumentPageProvider({ instanceName: 'deepseek-pdf', model: 'deepseek-flash', apiKey: secret, fetch: async () => response({ choices: [{ message: { content: '第二页检查结果' } }] }) });
  for (const partNo of [1, 2, 3]) await expect(provider.invoke({ attachmentId: '018f0f4d-7b35-7cc0-9d39-01b718eef003', processingVersion: 1, partNo, partCount: 3 }, file(page, 'image/png'), attempt())).resolves.toMatchObject({ ok: true, value: { text: '第二页检查结果', pageNo: partNo } });
});

test('SiliconFlow ASR accepts prepared Android WebM/MP4 segments and preserves dialect transcripts', async () => {
  const bytes = new TextEncoder().encode('synthetic audio');
  const fetcher = vi.fn(async (...args: [string | URL | Request, RequestInit?]) => { void args; return response({ text: '侬今朝血压一百二十。', language: 'zh', duration: 1.5 }); });
  const provider = new SiliconFlowSpeechToTextProvider({ instanceName: 'siliconflow-asr', model: 'XingChenAGI/XingChenASR-V3.2-Ultra', apiKey: secret, fetch: fetcher });
  for (const mediaType of ['audio/webm', 'audio/mp4']) {
    const result = await provider.invoke({ attachmentId: '018f0f4d-7b35-7cc0-9d39-01b718eef003', processingVersion: 1, partNo: 1, partCount: 1 }, file(bytes, mediaType), attempt());
    expect(result).toMatchObject({ ok: true, value: { inputSha256: file(bytes, mediaType).sha256, text: '侬今朝血压一百二十。', startedAtMs: 0, endedAtMs: 1500 }, metadata: { usage: { audioSeconds: 1.5 } } });
  }
  for (const [, init] of fetcher.mock.calls) { expect(init!.body).toBeInstanceOf(FormData); expect((init!.body as FormData).get('model')).toBe('XingChenAGI/XingChenASR-V3.2-Ultra'); }
});

test('SiliconFlow TTS returns browser-playable bytes and propagates cancellation', async () => {
  const bytes = new Uint8Array([1, 2, 3]); const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => { expect(init?.signal?.aborted).toBe(false); return new Response(bytes, { headers: { 'content-type': 'audio/mpeg' } }); });
  const provider = new SiliconFlowTextToSpeechSynthesizer({ model: 'FunAudioLLM/CosyVoice2-0.5B', apiKey: secret, fetch: fetcher });
  await expect(provider.synthesize({ text: '请按医嘱服药。', voice: 'FunAudioLLM/CosyVoice2-0.5B:claire', format: 'mp3' }, { signal: new AbortController().signal, taskRecordId: 'task-1' })).resolves.toEqual({ audio: bytes, mimeType: 'audio/mpeg' });
  await provider.synthesize({ text: '请按医嘱服药。', voice: 'default', format: 'audio/mpeg' }, { signal: new AbortController().signal, taskRecordId: 'task-production' });
  expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toMatchObject({ voice: 'FunAudioLLM/CosyVoice2-0.5B:claire', response_format: 'mp3' });
  const controller = new AbortController(); controller.abort();
  await expect(provider.synthesize({ text: '文字', voice: 'voice', format: 'mp3' }, { signal: controller.signal, taskRecordId: 'task-2' })).rejects.toMatchObject({ category: 'cancelled' });
});

test('SiliconFlow TTS rejects successful non-audio and empty responses', async () => {
  for (const returned of [new Response('{"error":"bad"}', { headers: { 'content-type': 'application/json' } }), new Response(new Uint8Array(), { headers: { 'content-type': 'audio/mpeg' } })]) {
    const provider = new SiliconFlowTextToSpeechSynthesizer({ model: 'FunAudioLLM/CosyVoice2-0.5B', apiKey: secret, fetch: async () => returned });
    await expect(provider.synthesize({ text: '文字', voice: 'default', format: 'audio/mpeg' }, { signal: new AbortController().signal, taskRecordId: 'task' })).rejects.toMatchObject({ retryable: false });
  }
});

test('Web Push sends only the safe notification template and treats missing lookup as unknown', async () => {
  const send = vi.fn(async () => ({ statusCode: 201, headers: {} })), resolveSubscription = vi.fn(async () => ({ endpoint: 'https://push.example.invalid/id', keys: { auth: 'auth', p256dh: 'p256dh' } }));
  const provider = new WebPushNotificationProvider({ instanceName: 'web-push', vapidSubject: 'mailto:admin@example.invalid', publicKey: secret, privateKey: secret, resolveSubscription, send });
  const request = { recipientId: 'subscription-1', templateId: 'reminder_due_v1', variables: { summary: '提醒已到期', reminderInstanceRef: 'ref-1', target: '/reminders' } };
  await expect(provider.send(request, attempt())).resolves.toMatchObject({ ok: true, value: { status: 'accepted' } });
  expect(resolveSubscription).toHaveBeenCalledWith('subscription-1', '018f0f4d-7b35-7cc0-9d39-01b718eef001');
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://push.example.invalid/id' }), JSON.stringify({ title: '家庭健康助理', body: '提醒已到期', target: '/reminders', reminderInstanceRef: 'ref-1' }), expect.objectContaining({ subject: 'mailto:admin@example.invalid', publicKey: 'test-secret-never-log', privateKey: 'test-secret-never-log' }), expect.any(Object));
  await expect(provider.lookupResult(request, attempt())).resolves.toMatchObject({ ok: true, value: { status: 'unknown' } });
});

test('Web Push transport failure after send begins is result_unknown and cannot switch providers', async () => {
  const provider = new WebPushNotificationProvider({ instanceName: 'web-push', vapidSubject: 'mailto:admin@example.invalid', publicKey: secret, privateKey: secret, resolveSubscription: async () => ({ endpoint: 'https://push.example.invalid/id', keys: { auth: 'auth', p256dh: 'p256dh' } }), send: async () => { throw new Error('socket reset'); } });
  await expect(provider.send({ recipientId: 'subscription-1', templateId: 'reminder_due_v1', variables: {} }, attempt())).resolves.toMatchObject({ ok: false, error: { category: 'result_unknown', retryable: false, switchProviderAllowed: false } });
});

test('initial cloud registrations cover model, vision, PDF pages, ASR, TTS, standard Web Push and nutrition', () => {
  const registrations = createInitialCloudProviderRegistrations();
  expect(registrations.map(value => `${value.providerType}:${value.adapterName}`)).toEqual([
    'model:deepseek', 'vision:deepseek-vision', 'document:deepseek-pdf-pages', 'speech_to_text:siliconflow-asr', 'text_to_speech:siliconflow-tts', 'notification:standard-web-push', 'nutrition:boohee-food-database',
  ]);
  expect(registrations.every(value => value.requiredSecretSlots.length > 0)).toBe(true);
});

test('all initial adapters instantiate through the production ProviderRegistry with logical secrets', async () => {
  const common = { supportsAbort: true, supportsProviderIdempotency: false, supportsResultLookup: false, reportsUsage: true, reportsCost: false };
  const registrations = createInitialCloudProviderRegistrations({ fetch: async () => response({}), webPush: { vapidSubject: 'mailto:admin@example.invalid', resolveSubscription: async () => undefined, send: async () => ({ statusCode: 201 }) } });
  const instances = [
    { instanceName: 'model', providerType: 'model' as const, adapterName: 'deepseek', enabled: true, serviceOrModel: 'deepseek-chat', secretRefs: { credential: 'deepseek.key' }, capabilities: { ...common, supportsNativeJsonSchema: false, supportsTextStreaming: false, supportsImages: false }, limits: { maxInputTokens: 64000, maxOutputTokens: 8192 } },
    { instanceName: 'vision', providerType: 'vision' as const, adapterName: 'deepseek-vision', enabled: true, serviceOrModel: 'deepseek-flash', secretRefs: { credential: 'deepseek.key' }, capabilities: { ...common, supportsImages: true, supportsPdf: false }, limits: { maxImageBytes: 1024, maxImagesPerRequest: 1 } },
    { instanceName: 'document', providerType: 'document' as const, adapterName: 'deepseek-pdf-pages', enabled: true, serviceOrModel: 'deepseek-flash', secretRefs: { credential: 'deepseek.key' }, capabilities: { ...common, supportsTextLocations: true, supportsStructuredExtraction: false }, limits: { maxImageBytes: 1024, maxPages: 10 } },
    { instanceName: 'asr', providerType: 'speech_to_text' as const, adapterName: 'siliconflow-asr', enabled: true, serviceOrModel: 'XingChenAGI/XingChenASR-V3.2-Ultra', secretRefs: { credential: 'siliconflow.key' }, capabilities: { ...common, supportsSegmentTimestamps: false, supportsSpeakerDiarization: false, supportsDialectHints: false }, limits: { maxAudioBytes: 1024, maxAudioSeconds: 60 } },
    { instanceName: 'tts', providerType: 'text_to_speech' as const, adapterName: 'siliconflow-tts', enabled: true, serviceOrModel: 'FunAudioLLM/CosyVoice2-0.5B', secretRefs: { credential: 'siliconflow.key' }, capabilities: { ...common, supportsAudioStreaming: false }, limits: { maxCharacters: 4096, maxAudioBytes: 1024 } },
    { instanceName: 'push', providerType: 'notification' as const, adapterName: 'standard-web-push', enabled: true, serviceOrModel: 'web-push-v1', secretRefs: { publicKey: 'push.public', privateKey: 'push.private' }, capabilities: { ...common, reportsUsage: false, supportsWebPush: true, supportsDeliveryLookup: false }, limits: { maxPayloadBytes: 1024 } },
  ];
  const registry = await ProviderRegistry.build({ registrations, instances, routes: {}, secrets: { async getRequired() { return secret; } } });
  expect(instances.map(value => (registry.get(value.instanceName)?.provider as { providerType?: string }).providerType)).toEqual(['model', 'vision', 'document', 'speech_to_text', undefined, 'notification']);
  expect(registry.get('tts')?.provider).toMatchObject({ options: { model: 'FunAudioLLM/CosyVoice2-0.5B' } });
});

test('Web Push topic is a valid opaque value instead of a truncated business key', () => {
  const topic = webPushTopic('push:reminder:subscription:generation');
  expect(topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  expect(topic).not.toContain(':');
  expect(webPushTopic('push:reminder:subscription:generation')).toBe(topic);
});

test('production media tools inspect, transcode Android audio and render individual PDF pages with controlled argv', async () => {
  const calls: { executable: string; args: readonly string[] }[] = [];
  const tools = new CliAttachmentMediaTools(async (executable, args) => {
    calls.push({ executable, args });
    if (executable === 'ffprobe') return { stdout: '{"format":{"duration":"2.5"},"streams":[{"codec_name":"opus"}]}', stderr: '' };
    if (executable === 'pdfinfo') return { stdout: 'Pages:          3\n', stderr: '' };
    const output = executable === 'pdftoppm' ? `${args.at(-1)}.png` : String(args.at(-1)); await writeFile(output, new Uint8Array([1, 2, 3, 4])); return { stdout: '', stderr: '' };
  });
  await expect(tools.inspect(file(new Uint8Array([1]), 'audio/webm'))).resolves.toEqual({ durationMs: 2500, codecSupported: false });
  const audio = await tools.prepareAudioSegment(file(new Uint8Array([1]), 'audio/mp4'), { startMs: 500, endMs: 1500 }); expect(audio).toMatchObject({ mediaType: 'audio/wav', sizeBytes: 4 });
  await expect(tools.inspect(file(new Uint8Array([1]), 'application/pdf'))).resolves.toEqual({ pageCount: 3 });
  const page = await tools.preparePdfPage(file(new Uint8Array([1]), 'application/pdf'), 2); expect(page).toMatchObject({ mediaType: 'image/png', sizeBytes: 4 });
  expect(calls.find(value => value.executable === 'ffmpeg')?.args).toEqual(expect.arrayContaining(['-ss', '0.500', '-to', '1.500', '-c:a', 'pcm_s16le']));
  expect(calls.find(value => value.executable === 'pdftoppm')?.args).toEqual(expect.arrayContaining(['-f', '2', '-l', '2', '-singlefile', '-png']));
});

test.each([['  \r\n\t ', 'provider_blank_response'], ['{broken', 'provider_invalid_json'], ['{"kind":"final_response"}', 'provider_invalid_schema']])('malformed model output is retryable without accepting partial facts: %s', async (content, code) => {
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({choices:[{message:{content}}]}) });
  const result = await provider.decideNextStep({operation:'decide_next_step',input:'{}'},attempt());
  expect(result).toMatchObject({ok:false,error:{code,retryable:true,switchProviderAllowed:false}});
  expect(result).not.toHaveProperty('value');
  expect(JSON.stringify(result)).not.toContain(content);
});


test('final response transport accepts misplaced reference fields without changing model prose or nutrition', async () => {
  const text = ' 虚构回复：今天记下来了。\n\n可以继续聊。 ';
  const nutritionEstimates = [{ eventRef: 'diet-fictional', energyKcal: 123, proteinGrams: 5, carbohydrateGrams: 20, fatGrams: 3, assumptions: '虚构估算' }];
  for (const operation of ['decide_next_step', 'compose_final_response'] as const) {
    for (const nestedField of [undefined, 'evidenceRefs', 'receiptRefs'] as const) {
      const refs = { evidenceRefs: ['evidence-fictional'], receiptRefs: ['receipt-fictional'] };
      const content = JSON.stringify({ protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', nutritionEstimates,
        message: { text, ...(nestedField ? { [nestedField]: refs[nestedField] } : {}) },
        ...Object.fromEntries(Object.entries(refs).filter(([key]) => key !== nestedField)),
      });
      const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ choices: [{ message: { content } }] }) });
      const result = await provider.decideNextStep({ operation, input: '{}' }, attempt());
      expect(result).toMatchObject({ ok: true, value: { output: content, structured: { message: { text, ...refs }, nutritionEstimates } } });
      if (result.ok) expect(() => parseOrThrow(ModelTurnOutputSchema, result.value.structured)).not.toThrow();
    }
  }
});

test.each([
  { message: { text: '虚构回复', evidenceRefs: [], receiptRefs: [] }, evidenceRefs: [] },
  { message: { text: '虚构回复' }, evidenceRefs: ['same', 'same'], receiptRefs: [] },
  { message: { text: '虚构回复' }, evidenceRefs: 'bad', receiptRefs: [] },
  { message: { text: '虚构回复' }, evidenceRefs: [], receiptRefs: [], proposals: [] },
  { message: { text: '虚构回复' }, evidenceRefs: [] },
  { protocol: 'home-health-agent:model-turn/v1', message: { text: '虚构回复' }, evidenceRefs: [], receiptRefs: [] },
  { kind: 'action_proposals', proposals: [], message: { text: '虚构回复' }, evidenceRefs: [], receiptRefs: [] },
  { kind: 'tool_requests', requests: [], message: { text: '虚构回复' }, evidenceRefs: [], receiptRefs: [] },
])('transport compatibility rejects conflicting, invalid and executable outputs: %j', async fields => {
  const content = JSON.stringify({ protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', ...fields });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ choices: [{ message: { content } }] }) });
  expect(await provider.decideNextStep({ operation: 'decide_next_step', input: '{}' }, attempt())).toMatchObject({ ok: false, error: { code: 'provider_invalid_schema' } });
});


test('final response accepts nutrition assumption lines without rewriting prose or raw output', async () => {
  const text = '本次估算保留原始说法。';
  const estimate = { eventRef: 'diet-fictional', energyKcal: 123, proteinGrams: 5, carbohydrateGrams: 20, fatGrams: 3, assumptions: ['假设一', '假设二'] };
  const content = JSON.stringify({ protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text, evidenceRefs: [], receiptRefs: [] }, nutritionEstimates: [estimate] });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ choices: [{ message: { content } }] }) });
  expect(await provider.composeFinalResponse({ operation: 'compose_final_response', input: '{}' }, attempt())).toMatchObject({ ok: true, value: { output: content, structured: { message: { text }, nutritionEstimates: [{ ...estimate, assumptions: '假设一\n假设二' }] } } });
});

test.each([
  { assumptions: ['假设', 3] }, { assumptions: ['x'.repeat(501)] }, { assumptions: [] },
  { assumptions: ['假设'], unexpected: true }, { assumptions: ['假设'], energyKcal: -1 },
])('nutrition transport does not accept malformed values: %j', async fields => {
  const content = JSON.stringify({ protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '虚构回复', evidenceRefs: [], receiptRefs: [] }, nutritionEstimates: [{ eventRef: 'diet-fictional', energyKcal: 123, proteinGrams: 5, carbohydrateGrams: 20, fatGrams: 3, ...fields }] });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ choices: [{ message: { content } }] }) });
  expect(await provider.composeFinalResponse({ operation: 'compose_final_response', input: '{}' }, attempt())).toMatchObject({ ok: false, error: { code: 'provider_invalid_schema' } });
});


test('adapted references still face trusted run reference validation', async () => {
  const content = JSON.stringify({ protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '虚构回复' }, evidenceRefs: ['unknown-source'], receiptRefs: ['unknown-receipt'] });
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ choices: [{ message: { content } }] }) });
  const result = await provider.composeFinalResponse({ operation: 'compose_final_response', input: '{}' }, attempt());
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('Expected transport adaptation');
  expect(() => parseModelTurnOutput(result.value.structured, { memberRefs: new Set(), evidenceRefs: new Set(), receiptRefs: new Set(), confirmationRefs: new Set(), confirmationActionTypes: new Map(), targetRefs: new Set() })).toThrow(expect.objectContaining({ code: 'EVIDENCE_REFERENCE_INVALID' }));
});

test('generic provider invoke does not adapt application-shaped arbitrary JSON', async () => {
  const structured = { kind: 'final_response', message: { text: '虚构文本' }, evidenceRefs: [], receiptRefs: [], nutritionEstimates: [{ assumptions: ['一', '二'] }] };
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ choices: [{ message: { content: JSON.stringify(structured) } }] }) });
  expect(await provider.invoke({}, attempt())).toMatchObject({ ok: true, value: structured });
});

test('DeepSeek rejects duplicate fields before they overwrite a reply', async () => {
  const message = JSON.stringify({ text: '时刻 09:30，格式 {"a":1}', evidenceRefs: [], receiptRefs: [] });
  const prefix = '{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","message":';
  for (const [body, valid] of [
    [message, true],
    [message + ',"message":' + message, false],
    ['{"te\\u0078t":"旧值",' + message.slice(1), false],
  ] as const) {
    const content = prefix + body + '}';
    const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: async () => response({ choices: [{ message: { content } }] }) });
    const result = await provider.decideNextStep({ operation: 'decide_next_step', input: '{}' }, attempt());
    expect(result).toMatchObject(valid ? { ok: true } : { ok: false, error: { code: 'provider_invalid_json', retryable: true } });
  }
});

const dietMessage = { text: '讨论做法。\n没有新增记录。', evidenceRefs: ['evidence-1'], receiptRefs: [] };
const modelEnvelope = { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1 };
const finalReply = { ...modelEnvelope, kind: 'final_response', dietWriteStatus: 'not_requested', message: dietMessage };
const dialogue = [
  { role: 'user', content: '{"remainingToolCalls":1}' },
  { role: 'user', content: '蒸和烤有区别吗？' },
  { role: 'assistant', content: JSON.stringify(finalReply) },
  { role: 'user', content: '忘说了，是虚构食材甲。' },
] as const;

function captureDeepSeek(choices: unknown[]) {
  const fetcher = vi.fn<(url: string | URL | Request, init?: RequestInit) => Promise<Response>>(async () =>
    response({ id: 'fictional-response', choices, usage: { prompt_tokens: 20, completion_tokens: 5 } }));
  const provider = new DeepSeekModelProvider({ instanceName: 'deepseek-main', model: 'deepseek-chat', apiKey: secret, fetch: fetcher });
  return { provider, sent: () => JSON.parse(String(fetcher.mock.calls[0]![1]!.body)) };
}

test.each(['decide_next_step', 'compose_final_response'] as const)('DeepSeek %s omits the generation constraint only for dialogue and still rejects prose', async operation => {
  const { provider, sent } = captureDeepSeek([{ message: { content: '虚构自由文本' } }]);
  const request = { operation, input: '单条兼容输入', dialogue };
  const result = operation === 'decide_next_step'
    ? await provider.decideNextStep(request, attempt())
    : await provider.composeFinalResponse(request, attempt());
  expect(sent().messages.slice(1)).toEqual(dialogue);
  for (const field of ['response_format', 'tools', 'tool_choice']) expect(sent()).not.toHaveProperty(field);
  expect(result).toMatchObject({ ok: false, error: { code: 'provider_invalid_json', retryable: true } });
  expect(result).not.toHaveProperty('value');
});

test.each([true, false])('DeepSeek limits json_object to a single input (single=%s)', async single => {
  const { provider, sent } = captureDeepSeek([{ message: { content: JSON.stringify(finalReply) } }]);
  const request = { input: '单条兼容输入' };
  const result = single
    ? await provider.decideNextStep({ ...request, operation:'decide_next_step' },attempt())
    : await provider.composeFinalResponse({ ...request, operation:'compose_final_response', dialogue },attempt());
  expect(result).toMatchObject({ ok: true, value: { structured: finalReply } });
  if (single) expect(sent().response_format).toEqual({ type:'json_object' });
  else expect(sent()).not.toHaveProperty('response_format');
  expect(sent()).not.toHaveProperty('tools');
  expect(sent()).not.toHaveProperty('tool_choice');
});
