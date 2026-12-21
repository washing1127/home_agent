import type { Static, TSchema } from '@sinclair/typebox';
import {
  ApiResponseSchema,
  AgentRunViewSchema,
  CurrentConversationStateSchema,
  CurrentConversationViewSchema,
  MessagePageSchema,
  MessageFavoriteSchema,
  MessageContextRequestSchema,
  MessageContextSchema,
  MessageSearchRequestSchema,
  SafeError,
  SessionViewSchema,
  SubmitMessageRequestSchema,
  UiPreferencesViewSchema,
  UpdateUiPreferencesRequestSchema,
} from '@home-health/contracts';
import {
  ResolveConfirmationResultSchema,
  SubmitMessageResultSchema,
  TtsRequestResultSchema,
  UploadAttachmentResultSchema,
  MemoryViewSchema,
} from './schemas';
import { parseClientValue } from './client-validation';

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type ApiClientOptions = Readonly<{ fetch?: FetchLike; csrfToken?: string }>;
type RequestOptions = Readonly<{ method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown; image?: Blob; headers?: Record<string,string>; signal?: AbortSignal }>;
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

  private async fetchApi(path: string, options: RequestInit) {
    const previous = this.#csrfToken;
    const response = await this.#fetch(path, options);
    const rotated = response.headers.get('x-csrf-token');
    // Ignore a delayed response from a previous login or an earlier rotation.
    if (previous===this.#csrfToken && !response.redirected && path.startsWith('/api/v1/')
        && rotated && /^[A-Za-z0-9_-]{32,128}$/.test(rotated)) this.#csrfToken=rotated;
    return response;
  }

  async isReachable(signal?: AbortSignal, timeoutMs = 2_000): Promise<boolean> {
    const timeoutController = new AbortController();
    const timeout = globalThis.setTimeout(() => timeoutController.abort(), timeoutMs);
    const combinedSignal = signal === undefined
      ? timeoutController.signal
      : AbortSignal.any([signal, timeoutController.signal]);
    try {
      const response = await this.#fetch('/health', {
        method: 'GET', credentials: 'same-origin', cache: 'no-store',
        signal: combinedSignal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      globalThis.clearTimeout(timeout);
    }
  }

  async get<T extends TSchema>(path: string, schema: T, signal?: AbortSignal): Promise<Static<T>> {
    return this.request(path, schema, { method: 'GET', ...(signal === undefined ? {} : { signal }) });
  }

  getWithServerTime<T extends TSchema>(path: string, schema: T, signal: AbortSignal) {
    return this.requestEnvelope(path, schema, { method: 'GET', signal });
  }

  async post<T extends TSchema>(path: string, body: unknown, schema: T, signal?: AbortSignal): Promise<Static<T>> {
    return this.request(path, schema, { method: 'POST', body, ...(signal === undefined ? {} : { signal }) });
  }

  async put<T extends TSchema>(path: string, body: unknown, schema: T, signal?: AbortSignal): Promise<Static<T>> {
    return this.request(path, schema, { method: 'PUT', body, ...(signal === undefined ? {} : { signal }) });
  }

  getSession(signal?: AbortSignal) { return this.get('/api/v1/session', SessionViewSchema, signal); }
  login(username:string,signal?:AbortSignal){return this.post('/api/v1/auth/login',{schemaVersion:1,username},SessionViewSchema,signal);}
  async logout(signal?:AbortSignal){await this.#fetch('/api/v1/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:'{}',...(signal?{signal}:{})});this.#csrfToken=undefined;}
  getCurrentConversation(signal?: AbortSignal) { return this.get('/api/v1/conversations/current', CurrentConversationViewSchema, signal); }
  getRun(runId:string,signal?:AbortSignal){return this.get(`/api/v1/agent-runs/${encodeURIComponent(runId)}`,AgentRunViewSchema,signal);}
  getCurrentState(signal?: AbortSignal) { return this.get('/api/v1/conversations/current/state', CurrentConversationStateSchema, signal); }
  getMessages(query: Readonly<{ limit?: number; cursor?: string; favorites?: boolean }> = {}, signal?: AbortSignal) {
    const params = new URLSearchParams();
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.favorites) params.set('favorites','1');
    if (query.cursor !== undefined) params.set('cursor', query.cursor);
    return this.get(`/api/v1/conversations/current/messages${params.size ? `?${params.toString()}` : ''}`, MessagePageSchema, signal);
  }
  setFavorite(body: Static<typeof MessageFavoriteSchema>, signal: AbortSignal) {
    return this.post('/api/v1/conversations/current/messages/favorite',
      parseClientValue(MessageFavoriteSchema,body),MessageFavoriteSchema,signal);
  }
  getMessageContext(body: Static<typeof MessageContextRequestSchema>, signal: AbortSignal) {
    return this.post('/api/v1/conversations/current/messages/context',
      parseClientValue(MessageContextRequestSchema,body),MessageContextSchema,signal);
  }
  searchMessages(body: Static<typeof MessageSearchRequestSchema>, signal?: AbortSignal) {
    return this.post('/api/v1/conversations/current/messages/search',
      parseClientValue(MessageSearchRequestSchema,body),MessagePageSchema,signal);
  }
  submitMessage(body: Static<typeof SubmitMessageRequestSchema>, signal?: AbortSignal) { return this.post('/api/v1/conversations/current/messages', parseClientValue(SubmitMessageRequestSchema, body), SubmitMessageResultSchema, signal); }
  requestTts(messageId: string, clientActionKey: string, signal?: AbortSignal) { return this.post(`/api/v1/messages/${encodeURIComponent(messageId)}/tts`, { clientActionKey }, TtsRequestResultSchema, signal); }
  resolveConfirmation(confirmationId: string, clientActionKey: string, decision: 'approve' | 'reject', signal?: AbortSignal) { return this.post(`/api/v1/confirmations/${encodeURIComponent(confirmationId)}/resolve`, { schemaVersion: 1, clientActionKey, decision }, ResolveConfirmationResultSchema, signal); }
  modifyConfirmation(confirmationId:string,clientActionKey:string,fields:{value:number},signal?:AbortSignal){return this.post(`/api/v1/confirmations/${encodeURIComponent(confirmationId)}/resolve`,{schemaVersion:1,clientActionKey,decision:'modify',fields},ResolveConfirmationResultSchema,signal);}
  getMemory(memoryId:string,signal?:AbortSignal){return this.get(`/api/v1/memories/${encodeURIComponent(memoryId)}`,MemoryViewSchema,signal);}
  updateMemory(memoryId:string,input:{schemaVersion:1;expectedVersion:number;fields:Record<string,string>;reason:string;clientActionKey:string},signal?:AbortSignal){return this.patch(`/api/v1/memories/${encodeURIComponent(memoryId)}`,input,MemoryViewSchema,signal);}
  retractMemory(memoryId:string,input:{schemaVersion:1;expectedVersion:number;reason:string;clientActionKey:string},signal?:AbortSignal){return this.post(`/api/v1/memories/${encodeURIComponent(memoryId)}/retract`,input,MemoryViewSchema,signal);}
  getUiPreferences(signal?: AbortSignal) { return this.get('/api/v1/ui-preferences', UiPreferencesViewSchema, signal); }
  updateUiPreferences(input: Static<typeof UpdateUiPreferencesRequestSchema>, signal?: AbortSignal) { return this.put('/api/v1/ui-preferences', parseClientValue(UpdateUiPreferencesRequestSchema, input), UiPreferencesViewSchema, signal); }
  async uploadAvatar(target: 'self' | 'assistant', blob: Blob, expectedVersion: number, signal?: AbortSignal) {
    const headers = new Headers({ accept: 'application/json', 'content-type': blob.type, 'x-avatar-expected-version': String(expectedVersion) });
    if (this.#csrfToken) headers.set('x-csrf-token', this.#csrfToken);
    let response: Response;
    try { response = await this.fetchApi(`/api/v1/avatars/${target}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, body: blob, ...(signal ? { signal } : {}) }); }
    catch (cause) { throw new SafeError({ code: 'TEMPORARILY_UNAVAILABLE', category: 'provider', retryable: true, userMessage: '网络暂时不可用，请稍后重试。', cause }); }
    let envelope: ApiEnvelope<typeof UiPreferencesViewSchema>;
    try { envelope = parseClientValue(ApiResponseSchema(UiPreferencesViewSchema), await response.json()) as typeof envelope; } catch (cause) { throw invalidResponse(cause); }
    if (!envelope.ok) throw apiFailure(envelope.error);
    if (!response.ok) throw invalidResponse();
    return envelope.data;
  }
  async uploadAttachment(file: File, clientAttachmentKey: string, signal?: AbortSignal) {
    const form = new FormData();
    form.append('clientAttachmentKey', clientAttachmentKey);
    form.append('purposeHint', file.type.startsWith('audio/') ? 'voice_message' : file.type.startsWith('image/') ? 'image' : 'document');
    form.append('file', file, file.name);
    const headers = new Headers({ accept: 'application/json' });
    if (this.#csrfToken) headers.set('x-csrf-token', this.#csrfToken);
    let response: Response;
    try { response = await this.fetchApi('/api/v1/attachments', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, body: form, ...(signal ? { signal } : {}) }); }
    catch (cause) { throw new SafeError({ code: 'TEMPORARILY_UNAVAILABLE', category: 'provider', retryable: true, userMessage: '网络暂时不可用，请稍后重试。', cause }); }
    const responseSchema = ApiResponseSchema(UploadAttachmentResultSchema);
    let envelope: Static<typeof responseSchema>;
    try { envelope = parseClientValue(responseSchema, await response.json()) as typeof envelope; } catch (cause) { throw invalidResponse(cause); }
    if (!envelope.ok) throw apiFailure(envelope.error);
    if (!response.ok) throw invalidResponse();
    return envelope.data;
  }

  async patch<T extends TSchema>(path:string,body:unknown,schema:T,signal?:AbortSignal):Promise<Static<T>>{return this.request(path,schema,{method:'PATCH',body,...(signal===undefined?{}:{signal})});}

  postImage<T extends TSchema>(path: string, image: Blob, schema: T, headers: Record<string,string>, signal: AbortSignal) {
    return this.request(path, schema, {method:'POST', image, headers, signal});
  }

  private async request<T extends TSchema>(path: string, schema: T, options: RequestOptions): Promise<Static<T>> {
    return (await this.requestEnvelope(path, schema, options)).data;
  }

  private async requestEnvelope<T extends TSchema>(path: string, schema: T, options: RequestOptions) {
    const headers = new Headers({ accept: 'application/json', ...options.headers });
    if (options.method !== 'GET') {
      headers.set('content-type', options.image?.type ?? 'application/json');
      if (this.#csrfToken) headers.set('x-csrf-token', this.#csrfToken);
    }
    let response: Response;
    try {
      response = await this.fetchApi(path, { method: options.method, credentials: 'same-origin', cache: 'no-store', headers, ...(options.image ? {body:options.image} : options.body === undefined ? {} : { body: JSON.stringify(options.body) }), ...(options.signal === undefined ? {} : { signal: options.signal }) });
    } catch (cause) {
      throw new SafeError({ code: 'TEMPORARILY_UNAVAILABLE', category: 'provider', retryable: true, userMessage: '网络暂时不可用，请稍后重试。', cause });
    }
    let raw: unknown;
    try { raw = await response.json(); } catch (cause) { throw invalidResponse(cause); }
    let envelope: ApiEnvelope<T>;
    try { envelope = parseClientValue(ApiResponseSchema(schema), raw) as ApiEnvelope<T>; } catch (cause) { throw invalidResponse(cause); }
    if (!envelope.ok) throw apiFailure(envelope.error);
    if (!response.ok) throw invalidResponse();
    return envelope;
  }
}
