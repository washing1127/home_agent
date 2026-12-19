import { startModelWireTrace, ModelTraceWriteError, type ModelWireTrace } from './model-wire-trace';
import { ModelTurnOutputSchema, SafeError, parseOrThrow, renderHarnessPrompt, fixedHarnessInstructions } from '@home-health/application';
import type { HarnessProfile } from '@home-health/application';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
  NotificationProvider,
  NotificationRequest,
  NotificationResponse,
  ProviderAttemptContext,
  ProviderError,
  ProviderResult,
  SecretValueLike,
} from '@home-health/application';
import type { AttachmentProviderRequest, AttachmentProviderResult, ProviderFileInput } from '@home-health/application';

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type BaseOptions = Readonly<{ instanceName: string; model: string; apiKey: SecretValueLike; endpoint?: string; fetch?: Fetch; maxOutputTokens?: number; harnessProfile?: HarnessProfile; modelTraceDirectory?: string }>;
type Json = Record<string, unknown>;

const now = () => new Date().toISOString();
function metadata(type: 'model' | 'vision' | 'speech_to_text' | 'notification', instance: string, service: string, startedAt: string, requestId?: string, usage?: Record<string, unknown>) {
  const finishedAt = now();
  return { schemaVersion: 1 as const, providerType: type, providerInstance: instance, serviceOrModel: service, ...(requestId ? { providerRequestId: requestId } : {}), startedAt, finishedAt, latencyMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)), ...(usage ? { usage } : {}) };
}
function errorFor(status: number, retryAfter: string | null): ProviderError {
  const retryAfterSeconds = retryAfter === null ? undefined : Number(retryAfter);
  if (status === 401 || status === 403) return { category: 'authentication', code: 'provider_authentication', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider authentication failed.', providerStatus: status };
  if (status === 429) return { category: 'rate_limited', code: 'provider_rate_limited', retryable: true, switchProviderAllowed: true, safeMessage: 'Provider rate limit reached.', providerStatus: status, ...(Number.isFinite(retryAfterSeconds) ? { retryAfterMs: Math.max(0, retryAfterSeconds! * 1000) } : {}) };
  if (status >= 500) return { category: 'service_unavailable', code: 'provider_service_unavailable', retryable: true, switchProviderAllowed: true, safeMessage: 'Provider service is unavailable.', providerStatus: status };
  return { category: 'invalid_request', code: 'provider_invalid_request', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider rejected the request.', providerStatus: status };
}
function failure<T>(type: 'model' | 'vision' | 'speech_to_text' | 'notification', instance: string, service: string, startedAt: string, error: ProviderError): ProviderResult<T> { return { ok: false, error, metadata: metadata(type, instance, service, startedAt) }; }
function thrown<T>(type: 'model' | 'vision' | 'speech_to_text' | 'notification', instance: string, service: string, startedAt: string, cause: unknown, signal: AbortSignal): ProviderResult<T> {
  const cancelled = signal.aborted || (cause instanceof DOMException && cause.name === 'AbortError');
  return failure(type, instance, service, startedAt, cancelled
    ? { category: 'cancelled', code: 'provider_cancelled', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider call was cancelled.' }
    : { category: 'network', code: 'provider_network', retryable: true, switchProviderAllowed: true, safeMessage: 'Provider network request failed.' });
}
function object(value: unknown): Json | undefined { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined; }
/** Transport compatibility only: keep prose and raw output intact; never repair actions. */
function canonicalReplyTransport(value: Json): Json {
  if (value.kind !== 'final_response') return value;
  const message = object(value.message);
  if (!message) return value;
  const normalized: Json & { message: Json } = { ...value, message: { ...message } };
  for (const field of ['evidenceRefs', 'receiptRefs'] as const) {
    // Duplicate locations are ambiguous even when their values happen to match.
    if (Object.hasOwn(value, field) && !Object.hasOwn(message, field)) {
      normalized.message[field] = value[field];
      delete normalized[field];
    }
  }
  if (Array.isArray(value.nutritionEstimates)) {
    normalized.nutritionEstimates = value.nutritionEstimates.map(item => {
      const estimate = object(item);
      if (!estimate || !Array.isArray(estimate.assumptions)
        || !estimate.assumptions.every(line => typeof line === 'string')) return item;
      return { ...estimate, assumptions: estimate.assumptions.join('\n') };
    });
  }
  return normalized;
}
function integer(value: unknown): number | undefined { return Number.isInteger(value) && Number(value) >= 0 ? Number(value) : undefined; }
async function json(response: Response): Promise<unknown> { try { return await response.json(); } catch { return undefined; } }
async function bytes(file: ProviderFileInput, maxBytes: number): Promise<Uint8Array> {
  if (file.sizeBytes > maxBytes) throw new LocalInputError('file_too_large');
  const chunks: Uint8Array[] = []; let total = 0;
  for await (const chunk of await file.openStream()) { total += chunk.byteLength; if (total > maxBytes) throw new LocalInputError('file_too_large'); chunks.push(chunk); }
  const output = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; } return output;
}
class LocalInputError extends Error { constructor(readonly code: string) { super(code); } }
function localFailure<T>(type: 'vision' | 'speech_to_text', instance: string, service: string, startedAt: string, cause: unknown): ProviderResult<T> | undefined {
  if (cause instanceof LocalInputError) return failure(type, instance, service, startedAt, { category: 'invalid_request', code: cause.code, retryable: false, switchProviderAllowed: false, safeMessage: 'Provider input exceeds the configured limit.' });
  return undefined;
}

export class DeepSeekModelProvider implements ModelProvider {
  readonly providerType = 'model' as const; readonly #fetch: Fetch; readonly #endpoint: string;
  constructor(readonly options: BaseOptions) { this.#fetch = options.fetch ?? globalThis.fetch; this.#endpoint = options.endpoint ?? 'https://api.deepseek.com'; }
  decideNextStep(request: ModelRequest, context: ProviderAttemptContext) { return this.call(request, context); }
  composeFinalResponse(request: ModelRequest, context: ProviderAttemptContext) { return this.call(request, context); }
  async invoke(request: unknown, context: ProviderAttemptContext): Promise<ProviderResult<unknown>> { const result = await this.call({ input: JSON.stringify(request), operation: 'compose_final_response' }, context, false); return result.ok ? { ...result, value: result.value.structured } : result; }
  private async call(request: ModelRequest, context: ProviderAttemptContext, validateTurn = true): Promise<ProviderResult<ModelResponse>> {
    const startedAt = now();
    let trace: ModelWireTrace | undefined;
    const complete = async (result: ProviderResult<ModelResponse>): Promise<ProviderResult<ModelResponse>> => {
      await trace?.finish(result.ok ? 'succeeded' : 'failed', result.ok ? undefined : result.error.code);
      return result;
    };
    try {
      const systemPrompt = request.systemPrompt ?? (!validateTurn ? '只返回一个 JSON 对象，不要添加 Markdown。' : fixedHarnessInstructions(request.operation === 'compose_final_response' ? 'finalResponse' : 'decision'));
      const editablePrompt = !request.systemPrompt && validateTurn && this.options.harnessProfile ? `\n${renderHarnessPrompt(this.options.harnessProfile, request.operation === 'compose_final_response' ? 'finalResponse' : 'decision')}` : '';
      const url = `${this.#endpoint}/chat/completions`, credential = this.options.apiKey.reveal();
      // Multi-turn chat is prompted for JSON and strictly parsed below. Reserve
      // DeepSeek's json_object mode for single-input calls such as summarization.
      const format = request.dialogue ? {} : {response_format: {type:'json_object'}};
      const requestBody = JSON.stringify({ model: this.options.model, messages: [{ role: 'system', content: systemPrompt + editablePrompt }, ...(request.dialogue ?? [{ role: 'user', content: request.input }])], ...format, max_tokens: this.options.maxOutputTokens ?? 8192, stream: false });
      if (this.options.modelTraceDirectory) trace = await startModelWireTrace(this.options.modelTraceDirectory, { context, instanceName: this.options.instanceName, model: this.options.model, url, body: requestBody, credential });
      const response = await this.#fetch(url, { method: 'POST', signal: context.signal, headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, body: requestBody });
      let parsedBody: unknown;
      if (trace) {
        const responseBody = await response.text();
        await trace.response(response.status, responseBody);
        try { parsedBody = JSON.parse(responseBody) as unknown; } catch { /* Preserve the raw response before validation. */ }
      }
      if (!response.ok) return await complete(failure('model', this.options.instanceName, this.options.model, startedAt, errorFor(response.status, response.headers.get('retry-after'))));
      if (!trace) parsedBody = await json(response);
      const body = object(parsedBody), choices = Array.isArray(body?.choices) ? body.choices : [], message = object(object(choices[0])?.message), output = message?.content;
      if (typeof output !== 'string') return await complete(failure('model', this.options.instanceName, this.options.model, startedAt, { category: 'invalid_response', code: 'provider_invalid_response', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider returned an invalid response.' }));
      if (validateTurn && !output.trim()) {
        return await complete(failure('model', this.options.instanceName, this.options.model, startedAt, {
          category: 'invalid_response', code: 'provider_blank_response', retryable: true,
          switchProviderAllowed: false, safeMessage: 'Provider returned blank content.',
        }));
      }
      // Syntax and protocol failures are separate diagnostics; both use the existing retry budget.
      let parsed: unknown;
      try { parsed = parseModelJson(output); }
      catch { return await complete(failure('model', this.options.instanceName, this.options.model, startedAt, { category: 'invalid_response', code: 'provider_invalid_json', retryable: true, switchProviderAllowed: false, safeMessage: 'Provider returned invalid JSON.' })); }
      let structured: Json;
      try {
        const value = object(parsed);
        if (!value) throw new Error('MODEL_OBJECT_REQUIRED');
        structured = validateTurn ? parseOrThrow(ModelTurnOutputSchema, canonicalReplyTransport(value)) : value;
      } catch { return await complete(failure('model', this.options.instanceName, this.options.model, startedAt, { category: 'invalid_response', code: 'provider_invalid_schema', retryable: true, switchProviderAllowed: false, safeMessage: 'Provider output does not match the model protocol.' })); }
      const usage = object(body?.usage), normalizedUsage = { ...(integer(usage?.prompt_tokens) === undefined ? {} : { inputTokens: integer(usage?.prompt_tokens) }), ...(integer(usage?.completion_tokens) === undefined ? {} : { outputTokens: integer(usage?.completion_tokens) }), ...(integer(usage?.prompt_cache_hit_tokens) === undefined ? {} : { cachedInputTokens: integer(usage?.prompt_cache_hit_tokens) }) };
      return await complete({ ok: true, value: { output, structured }, metadata: metadata('model', this.options.instanceName, this.options.model, startedAt, typeof body?.id === 'string' ? body.id : undefined, normalizedUsage) });
    } catch (cause) {
      const traceFailure = () => failure<ModelResponse>('model', this.options.instanceName, this.options.model, startedAt, { category: 'internal_adapter_error', code: 'model_trace_write_failed', retryable: false, switchProviderAllowed: false, safeMessage: 'Model request trace could not be written.' });
      if (cause instanceof ModelTraceWriteError) return traceFailure();
      try { return await complete(thrown('model', this.options.instanceName, this.options.model, startedAt, cause, context.signal)); }
      catch { return traceFailure(); }
    }
  }
}

export class DeepSeekVisionProvider {
  readonly providerType = 'vision' as const; readonly #fetch: Fetch; readonly #endpoint: string; readonly #maxBytes: number;
  constructor(readonly options: BaseOptions & { maxImageBytes?: number }) { this.#fetch = options.fetch ?? globalThis.fetch; this.#endpoint = options.endpoint ?? 'https://api.deepseek.com'; this.#maxBytes = options.maxImageBytes ?? 32 * 1024 * 1024; }
  async invoke(_request: AttachmentProviderRequest, file: ProviderFileInput, context: ProviderAttemptContext): Promise<ProviderResult<AttachmentProviderResult>> {
    const startedAt = now();
    if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.mediaType)) return failure('vision', this.options.instanceName, this.options.model, startedAt, { category: 'invalid_request', code: 'unsupported_image_type', retryable: false, switchProviderAllowed: false, safeMessage: 'Image type is unsupported.' });
    try {
      const content = Buffer.from(await bytes(file, this.#maxBytes)).toString('base64');
      const response = await this.#fetch(`${this.#endpoint}/chat/completions`, { method: 'POST', signal: context.signal, headers: { authorization: `Bearer ${this.options.apiKey.reveal()}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: this.options.model, messages: [{ role: 'user', content: [{ type: 'text', text: 'Describe the visible content faithfully and extract all visible text. For food, describe visible items, apparent portions and uncertainty without claiming exact nutrition. Preserve all numbers and units. Do not infer medical facts that are not visible.' }, { type: 'image_url', image_url: { url: `data:${file.mediaType};base64,${content}`, detail: 'original' } }] }], stream: false }) });
      if (!response.ok) return failure('vision', this.options.instanceName, this.options.model, startedAt, errorFor(response.status, response.headers.get('retry-after')));
      const body = object(await json(response)), choices = Array.isArray(body?.choices) ? body.choices : [], message = object(object(choices[0])?.message), text = message?.content;
      if (typeof text !== 'string') return failure('vision', this.options.instanceName, this.options.model, startedAt, { category: 'invalid_response', code: 'provider_invalid_response', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider returned an invalid response.' });
      const usage = object(body?.usage);
      return { ok: true, value: { inputSha256: file.sha256, text, warnings: [], region: { x: 0, y: 0, width: 1, height: 1 } }, metadata: metadata('vision', this.options.instanceName, this.options.model, startedAt, typeof body?.id === 'string' ? body.id : undefined, { imageCount: 1, ...(integer(usage?.prompt_tokens) === undefined ? {} : { inputTokens: integer(usage?.prompt_tokens) }), ...(integer(usage?.completion_tokens) === undefined ? {} : { outputTokens: integer(usage?.completion_tokens) }) }) };
    } catch (cause) { return localFailure('vision', this.options.instanceName, this.options.model, startedAt, cause) ?? thrown('vision', this.options.instanceName, this.options.model, startedAt, cause, context.signal); }
  }
}

export class SiliconFlowSpeechToTextProvider {
  readonly providerType = 'speech_to_text' as const; readonly #fetch: Fetch; readonly #endpoint: string; readonly #maxBytes: number;
  constructor(readonly options: BaseOptions & { maxAudioBytes?: number; language?: string }) { this.#fetch = options.fetch ?? globalThis.fetch; this.#endpoint = options.endpoint ?? 'https://api.siliconflow.cn'; this.#maxBytes = options.maxAudioBytes ?? 25 * 1024 * 1024; }
  async invoke(request: AttachmentProviderRequest, file: ProviderFileInput, context: ProviderAttemptContext): Promise<ProviderResult<AttachmentProviderResult>> {
    const startedAt = now();
    if (!file.mediaType.startsWith('audio/')) return failure('speech_to_text', this.options.instanceName, this.options.model, startedAt, { category: 'invalid_request', code: 'unsupported_audio_type', retryable: false, switchProviderAllowed: false, safeMessage: 'Audio type is unsupported.' });
    try {
      const audio = await bytes(file, this.#maxBytes), audioBuffer = new ArrayBuffer(audio.byteLength); new Uint8Array(audioBuffer).set(audio);
      const form = new FormData(); form.set('model', this.options.model); if (this.options.language) form.set('language', this.options.language); form.set('file', new Blob([audioBuffer], { type: file.mediaType }), `part-${request.partNo}.${extension(file.mediaType)}`);
      const response = await this.#fetch(`${this.#endpoint}/v1/audio/transcriptions`, { method: 'POST', signal: context.signal, headers: { authorization: `Bearer ${this.options.apiKey.reveal()}` }, body: form });
      if (!response.ok) return failure('speech_to_text', this.options.instanceName, this.options.model, startedAt, errorFor(response.status, response.headers.get('retry-after')));
      const body = object(await json(response)), text = body?.text;
      if (typeof text !== 'string') return failure('speech_to_text', this.options.instanceName, this.options.model, startedAt, { category: 'invalid_response', code: 'provider_invalid_response', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider returned an invalid transcription.' });
      const durationValue = body?.duration, duration = typeof durationValue === 'number' && durationValue >= 0 ? durationValue : undefined;
      return { ok: true, value: { inputSha256: file.sha256, text, warnings: [], ...(duration === undefined ? {} : { startedAtMs: 0, endedAtMs: Math.round(duration * 1000) }) }, metadata: metadata('speech_to_text', this.options.instanceName, this.options.model, startedAt, typeof body?.id === 'string' ? body.id : undefined, duration === undefined ? undefined : { audioSeconds: duration }) };
    } catch (cause) { return localFailure('speech_to_text', this.options.instanceName, this.options.model, startedAt, cause) ?? thrown('speech_to_text', this.options.instanceName, this.options.model, startedAt, cause, context.signal); }
  }
}
function extension(mediaType: string) { return mediaType.includes('webm') ? 'webm' : mediaType.includes('mp4') ? 'm4a' : mediaType.includes('wav') ? 'wav' : 'audio'; }

export class SiliconFlowTextToSpeechSynthesizer {
  readonly #fetch: Fetch; readonly #endpoint: string; readonly #maxCharacters: number; readonly #maxAudioBytes: number;
  constructor(readonly options: Omit<BaseOptions, 'instanceName'> & { instanceName?: string; maxCharacters?: number; maxAudioBytes?: number }) { this.#fetch = options.fetch ?? globalThis.fetch; this.#endpoint = options.endpoint ?? 'https://api.siliconflow.cn'; this.#maxCharacters = options.maxCharacters ?? 4096; this.#maxAudioBytes = options.maxAudioBytes ?? 16 * 1024 * 1024; }
  async synthesize(input: { text: string; voice: string; format: string }, context: { signal: AbortSignal; taskRecordId: string }) {
    if (context.signal.aborted) throw new SafeError({ code: 'PROVIDER_CANCELLED', category: 'cancelled', retryable: false, userMessage: '语音生成已取消。' });
    if (!input.text || [...input.text].length > this.#maxCharacters) throw new SafeError({ code: 'TTS_TEXT_INVALID', category: 'validation', retryable: false, userMessage: '需要朗读的文字长度不符合要求。' });
    try {
      const voice = input.voice === 'default' ? `${this.options.model}:claire` : input.voice, responseFormat = normalizeAudioFormat(input.format);
      const response = await this.#fetch(`${this.#endpoint}/v1/audio/speech`, { method: 'POST', signal: context.signal, headers: { authorization: `Bearer ${this.options.apiKey.reveal()}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: this.options.model, input: input.text, voice, response_format: responseFormat }) });
      if (!response.ok) { const mapped = errorFor(response.status, response.headers.get('retry-after')); throw new SafeError({ code: mapped.code, category: 'provider', retryable: mapped.retryable, userMessage: '暂时无法生成语音。', ...(mapped.retryAfterMs === undefined ? {} : { retryAfterMs: mapped.retryAfterMs }) }); }
      const mimeType = response.headers.get('content-type')?.split(';')[0] || mediaType(responseFormat);
      if (!['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/opus'].includes(mimeType)) throw new SafeError({ code: 'TTS_RESPONSE_INVALID', category: 'provider', retryable: false, userMessage: '语音服务返回了无效内容。' });
      const length = Number(response.headers.get('content-length')); if (Number.isFinite(length) && length > this.#maxAudioBytes) throw new SafeError({ code: 'TTS_RESPONSE_TOO_LARGE', category: 'provider', retryable: false, userMessage: '语音服务返回内容过大。' });
      const audio = new Uint8Array(await response.arrayBuffer()); if (!audio.byteLength || audio.byteLength > this.#maxAudioBytes) throw new SafeError({ code: 'TTS_RESPONSE_INVALID', category: 'provider', retryable: false, userMessage: '语音服务返回了无效内容。' });
      return { audio, mimeType };
    } catch (cause) {
      if (cause instanceof SafeError) throw cause;
      throw new SafeError({ code: context.signal.aborted ? 'PROVIDER_CANCELLED' : 'PROVIDER_NETWORK', category: context.signal.aborted ? 'cancelled' : 'provider', retryable: !context.signal.aborted, userMessage: context.signal.aborted ? '语音生成已取消。' : '暂时无法生成语音。' });
    }
  }
}
function mediaType(format: string) { return format === 'wav' ? 'audio/wav' : format === 'opus' ? 'audio/ogg' : 'audio/mpeg'; }
function normalizeAudioFormat(format: string) { if (format === 'audio/mpeg' || format === 'mp3') return 'mp3'; if (format === 'audio/wav' || format === 'wav') return 'wav'; if (format === 'audio/ogg' || format === 'opus') return 'opus'; return format; }

type PushSubscription = Readonly<{ endpoint: string; keys: { auth: string; p256dh: string } }>;
type PushSend = (subscription: PushSubscription, payload: string, vapid: { subject: string; publicKey: string; privateKey: string }, options: { signal: AbortSignal; idempotencyKey: string }) => Promise<{ statusCode: number; headers?: Readonly<Record<string, string>> }>;
export type WebPushProviderDependencies = Readonly<{ vapidSubject: string; resolveSubscription(id: string, householdId: string): Promise<PushSubscription | undefined>; send: PushSend }>;
export class WebPushNotificationProvider implements NotificationProvider {
  readonly providerType = 'notification' as const;
  constructor(readonly options: Readonly<{ instanceName: string; vapidSubject: string; publicKey: SecretValueLike; privateKey: SecretValueLike; resolveSubscription(id: string, householdId: string): Promise<PushSubscription | undefined>; send: PushSend }>) {}
  async send(request: NotificationRequest, context: ProviderAttemptContext): Promise<ProviderResult<NotificationResponse>> {
    const startedAt = now(); let sendStarted = false;
    try {
      const subscription = await this.options.resolveSubscription(request.recipientId, context.householdId);
      if (!subscription) return failure('notification', this.options.instanceName, 'web-push', startedAt, { category: 'invalid_request', code: 'subscription_expired', retryable: false, switchProviderAllowed: false, safeMessage: 'Push subscription is unavailable.' });
      const payload = JSON.stringify({ title: '家庭健康助理', body: request.variables.summary ?? '有一条新提醒', target: request.variables.target ?? '/reminders', ...(request.variables.reminderInstanceRef ? { reminderInstanceRef: request.variables.reminderInstanceRef } : {}) });
      sendStarted = true; const sent = await this.options.send(subscription, payload, { subject: this.options.vapidSubject, publicKey: this.options.publicKey.reveal(), privateKey: this.options.privateKey.reveal() }, { signal: context.signal, idempotencyKey: context.idempotencyKey });
      if (sent.statusCode === 404 || sent.statusCode === 410) return failure('notification', this.options.instanceName, 'web-push', startedAt, { category: 'invalid_request', code: 'subscription_expired', retryable: false, switchProviderAllowed: false, safeMessage: 'Push subscription expired.', providerStatus: sent.statusCode });
      if (sent.statusCode < 200 || sent.statusCode >= 300) return failure('notification', this.options.instanceName, 'web-push', startedAt, errorFor(sent.statusCode, sent.headers?.['retry-after'] ?? null));
      return { ok: true, value: { status: 'accepted', externalRef: context.idempotencyKey }, metadata: metadata('notification', this.options.instanceName, 'web-push', startedAt) };
    } catch (cause) { return sendStarted && !context.signal.aborted ? failure('notification', this.options.instanceName, 'web-push', startedAt, { category: 'result_unknown', code: 'push_result_unknown', retryable: false, switchProviderAllowed: false, safeMessage: 'Push delivery result is unknown.' }) : thrown('notification', this.options.instanceName, 'web-push', startedAt, cause, context.signal); }
  }
  async lookupResult(request: NotificationRequest, context: ProviderAttemptContext): Promise<ProviderResult<NotificationResponse>> { void request; void context; const startedAt = now(); return { ok: true, value: { status: 'unknown' }, metadata: metadata('notification', this.options.instanceName, 'web-push', startedAt) }; }
}

export class DeepSeekDocumentPageProvider {
  readonly providerType = 'document' as const; readonly #vision: DeepSeekVisionProvider;
  constructor(readonly options: BaseOptions & { maxImageBytes?: number }) { this.#vision = new DeepSeekVisionProvider(options); }
  async invoke(request: AttachmentProviderRequest, file: ProviderFileInput, context: ProviderAttemptContext): Promise<ProviderResult<AttachmentProviderResult>> {
    const result = await this.#vision.invoke(request, file, context);
    if (!result.ok) return result;
    const page: AttachmentProviderResult = { ...result.value }; delete page.region;
    return { ...result, value: { ...page, pageNo: request.partNo }, metadata: { ...result.metadata, providerType: 'document', usage: { ...result.metadata.usage, documentPages: 1 } } };
  }
}

export { createInitialCloudProviderRegistrations } from './registrations';
export { BooheeFoodDatabaseProvider } from './boohee';
export type { BooheeFoodDatabaseOptions, BooheeFoodDatabaseRequest, BooheeMealAnalysisResult } from './boohee';
export { standardWebPushSend, webPushTopic } from './web-push-transport';
export { CliAttachmentMediaTools, type MediaCommandRunner } from './media-tools';

export type {BooheeCatalogCache} from './boohee-catalog';

// JSON.parse keeps only the last occurrence of each key. Each colon outside
// strings must therefore correspond to one own property in the parsed tree.
function parseModelJson(output: string): unknown {
  let properties = 0;
  const value: unknown = JSON.parse(output, (_key, item: unknown) => {
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) properties += Object.keys(item).length;
    return item;
  });
  let quoted = false;
  for (let i = 0; i < output.length; i++) {
    if (quoted && output[i] === '\\') i++;
    else if (output[i] === '"') quoted = !quoted;
    else if (!quoted && output[i] === ':') properties--;
  }
  if (properties !== 0) throw new Error('MODEL_DUPLICATE_JSON_KEY');
  return value;
}
