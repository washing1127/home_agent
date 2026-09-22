import type { Static, TSchema } from '@sinclair/typebox';
import {
  ApiResponseSchema,
  CurrentConversationStateSchema,
  CurrentConversationViewSchema,
  MessagePageSchema,
  SafeError,
  SessionViewSchema,
  SubmitMessageRequestSchema,
  TodayTodosSchema,
  parseOrThrow,
} from '@home-health/contracts';
import {
  CancelReminderResultSchema,
  ClientActionRequestSchema,
  CompleteReminderResultSchema,
  ResolveConfirmationResultSchema,
  SnoozeReminderResultSchema,
  SubmitMessageResultSchema,
  TtsRequestResultSchema,
  UploadAttachmentResultSchema,
  PushConfigSchema,
  PushSubscriptionResultSchema,
} from './schemas';

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type ApiClientOptions = Readonly<{ fetch?: FetchLike; csrfToken?: string }>;
type ApiEnvelope<T extends TSchema> =
  | { ok: true; data: Static<T>; requestId: string; serverTime: string }
  | { ok: false; error: { code: string; message: string; retryable: boolean; retryAfterSeconds?: number }; requestId: string; serverTime: string };

const invalidResponse = (cause?: unknown) => new SafeError({
  code: 'INVALID_API_RESPONSE', category: 'protocol', retryable: false,
  userMessage: '服务器返回的数据格式无效。', cause,
});

function apiFailure(error: { code: string; message: string; retryable: boolean; retryAfterSeconds?: number }): SafeError {
  return new SafeError({
    code: error.code,
    category: error.code === 'FORBIDDEN' || error.code === 'AUTH_SESSION_INVALID' ? 'permission' : error.code.includes('CONFLICT') ? 'conflict' : error.code === 'VALIDATION_ERROR' ? 'validation' : 'provider',
    retryable: error.retryable,
    userMessage: error.message,
    ...(error.retryAfterSeconds === undefined ? {} : { retryAfterMs: error.retryAfterSeconds * 1_000 }),
  });
}

export class ApiClient {
  readonly #fetch: FetchLike;
  #csrfToken: string | undefined;

  constructor(options: ApiClientOptions = {}) {
    if (!options.fetch && typeof globalThis.fetch !== 'function') throw new Error('Fetch API is unavailable.');
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#csrfToken = options.csrfToken;
  }

  setCsrfToken(token: string | undefined): void { this.#csrfToken = token; }

  async get<T extends TSchema>(path: string, schema: T, signal?: AbortSignal): Promise<Static<T>> {
    return this.request(path, schema, { method: 'GET', ...(signal === undefined ? {} : { signal }) });
  }

  async post<T extends TSchema>(path: string, body: unknown, schema: T, signal?: AbortSignal): Promise<Static<T>> {
    return this.request(path, schema, { method: 'POST', body, ...(signal === undefined ? {} : { signal }) });
  }

  getSession(signal?: AbortSignal) { return this.get('/api/v1/session', SessionViewSchema, signal); }
  login(username:string,password:string,signal?:AbortSignal){return this.post('/api/v1/auth/login',{schemaVersion:1,username,password},SessionViewSchema,signal);}
  async logout(signal?:AbortSignal){await this.#fetch('/api/v1/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:'{}',...(signal?{signal}:{})});this.#csrfToken=undefined;}
  getCurrentConversation(signal?: AbortSignal) { return this.get('/api/v1/conversations/current', CurrentConversationViewSchema, signal); }
  getCurrentState(signal?: AbortSignal) { return this.get('/api/v1/conversations/current/state', CurrentConversationStateSchema, signal); }
  getMessages(query: Readonly<{ limit?: number; cursor?: string }> = {}, signal?: AbortSignal) {
    const params = new URLSearchParams();
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.cursor !== undefined) params.set('cursor', query.cursor);
    return this.get(`/api/v1/conversations/current/messages${params.size ? `?${params.toString()}` : ''}`, MessagePageSchema, signal);
  }
  getTodayTodos(signal?: AbortSignal) { return this.get('/api/v1/todos/today', TodayTodosSchema, signal); }
  submitMessage(body: Static<typeof SubmitMessageRequestSchema>, signal?: AbortSignal) { return this.post('/api/v1/conversations/current/messages', parseOrThrow(SubmitMessageRequestSchema, body), SubmitMessageResultSchema, signal); }
  completeReminder(instanceId: string, actionKey: string, signal?: AbortSignal) { return this.post(`/api/v1/reminder-instances/${encodeURIComponent(instanceId)}/complete`, parseOrThrow(ClientActionRequestSchema, { schemaVersion: 1, actionKey }), CompleteReminderResultSchema, signal); }
  snoozeReminder(instanceId: string, actionKey: string, scheduledAt: string, signal?: AbortSignal) { return this.post(`/api/v1/reminder-instances/${encodeURIComponent(instanceId)}/snooze`, { schemaVersion: 1, actionKey, scheduledAt }, SnoozeReminderResultSchema, signal); }
  cancelReminder(reminderId: string, actionKey: string, signal?: AbortSignal) { return this.post(`/api/v1/reminders/${encodeURIComponent(reminderId)}/cancel`, parseOrThrow(ClientActionRequestSchema, { schemaVersion: 1, actionKey }), CancelReminderResultSchema, signal); }
  requestTts(messageId: string, clientActionKey: string, signal?: AbortSignal) { return this.post(`/api/v1/messages/${encodeURIComponent(messageId)}/tts`, { clientActionKey }, TtsRequestResultSchema, signal); }
  resolveConfirmation(confirmationId: string, clientActionKey: string, decision: 'approve' | 'reject', signal?: AbortSignal) { return this.post(`/api/v1/confirmations/${encodeURIComponent(confirmationId)}/resolve`, { schemaVersion: 1, clientActionKey, decision }, ResolveConfirmationResultSchema, signal); }
  getPushConfig(signal?:AbortSignal){return this.get('/api/v1/push-subscription/config',PushConfigSchema,signal);}
  savePushSubscription(body:{endpoint:string;keys:{p256dh:string;auth:string}},signal?:AbortSignal){return this.request('/api/v1/push-subscription',PushSubscriptionResultSchema,{method:'PUT',body:{schemaVersion:1,...body},...(signal?{signal}:{})});}
  async uploadAttachment(file: File, clientAttachmentKey: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append('clientAttachmentKey', clientAttachmentKey);
    form.append('purposeHint', file.type.startsWith('audio/') ? 'voice_message' : file.type.startsWith('image/') ? 'image' : 'document');
    form.append('file', file, file.name);
    const headers = new Headers({ accept: 'application/json' });
    if (this.#csrfToken) headers.set('x-csrf-token', this.#csrfToken);
    let response: Response;
    try { response = await this.#fetch('/api/v1/attachments', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, body: form, ...(signal ? { signal } : {}) }); }
    catch (cause) { throw new SafeError({ code: 'TEMPORARILY_UNAVAILABLE', category: 'provider', retryable: true, userMessage: '网络暂时不可用，请稍后重试。', cause }); }
    const responseSchema = ApiResponseSchema(UploadAttachmentResultSchema);
    let envelope: Static<typeof responseSchema>;
    try { envelope = parseOrThrow(responseSchema, await response.json()) as typeof envelope; } catch (cause) { throw invalidResponse(cause); }
    if (!envelope.ok) throw apiFailure(envelope.error);
    if (!response.ok) throw invalidResponse();
    return envelope.data;
  }

  private async request<T extends TSchema>(path: string, schema: T, options: Readonly<{ method: 'GET' | 'POST' | 'PUT'; body?: unknown; signal?: AbortSignal }>): Promise<Static<T>> {
    const headers = new Headers({ accept: 'application/json' });
    if (options.method !== 'GET') {
      headers.set('content-type', 'application/json');
      if (this.#csrfToken) headers.set('x-csrf-token', this.#csrfToken);
    }
    let response: Response;
    try {
      response = await this.#fetch(path, { method: options.method, credentials: 'same-origin', cache: 'no-store', headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }), ...(options.signal === undefined ? {} : { signal: options.signal }) });
    } catch (cause) {
      throw new SafeError({ code: 'TEMPORARILY_UNAVAILABLE', category: 'provider', retryable: true, userMessage: '网络暂时不可用，请稍后重试。', cause });
    }
    let raw: unknown;
    try { raw = await response.json(); } catch (cause) { throw invalidResponse(cause); }
    let envelope: ApiEnvelope<T>;
    try { envelope = parseOrThrow(ApiResponseSchema(schema), raw) as ApiEnvelope<T>; } catch (cause) { throw invalidResponse(cause); }
    if (!envelope.ok) throw apiFailure(envelope.error);
    if (!response.ok) throw invalidResponse();
    return envelope.data as Static<T>;
  }
}
