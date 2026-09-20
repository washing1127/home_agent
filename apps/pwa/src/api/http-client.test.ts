import { Type } from '@sinclair/typebox';
import { SafeError, StrictObject } from '@home-health/contracts';
import { describe, expect, test, vi } from 'vitest';
import { ApiClient, type FetchLike } from './http-client';

const ResultSchema = StrictObject({ value: Type.String() });
const success = (data: unknown) => ({ ok: true, data, requestId: 'request-1', serverTime: '2026-09-20T00:00:00Z' });

describe('ApiClient', () => {
  test('uses network-only same-origin requests for API reads', async () => {
    const fetch = vi.fn<FetchLike>(async () => new Response(JSON.stringify(success({ value: 'fresh' })), { status: 200, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ fetch });

    await expect(client.get('/api/v1/conversations/current', ResultSchema)).resolves.toEqual({ value: 'fresh' });

    const [, request] = fetch.mock.calls[0]!;
    expect(request).toMatchObject({ credentials: 'same-origin', cache: 'no-store' });
    expect(new Headers(request?.headers).get('accept')).toBe('application/json');
  });

  test('sends the current CSRF token only for JSON mutations', async () => {
    const fetch = vi.fn<FetchLike>(async () => new Response(JSON.stringify(success({ value: 'saved' })), { status: 202, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ fetch, csrfToken: 'csrf-token' });

    await client.post('/api/v1/conversations/current/messages', { schemaVersion: 1, clientMessageKey: 'message-1', text: '你好' }, ResultSchema);

    const [path, request] = fetch.mock.calls[0]!;
    expect(path).toBe('/api/v1/conversations/current/messages');
    expect(request).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store', body: JSON.stringify({ schemaVersion: 1, clientMessageKey: 'message-1', text: '你好' }) });
    expect(new Headers(request?.headers).get('content-type')).toBe('application/json');
    expect(new Headers(request?.headers).get('x-csrf-token')).toBe('csrf-token');
  });

  test('maps a validated safe API failure without exposing response internals', async () => {
    const fetch = vi.fn<FetchLike>(async () => new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED', message: '请稍后再试。', retryable: true, retryAfterSeconds: 12 }, requestId: 'request-2', serverTime: '2026-09-20T00:00:00Z' }), { status: 429, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ fetch });

    await expect(client.get('/api/v1/example', ResultSchema)).rejects.toMatchObject({ name: 'SafeError', code: 'RATE_LIMITED', userMessage: '请稍后再试。', retryable: true, retryAfterMs: 12_000 } satisfies Partial<SafeError>);
  });

  test('rejects a malformed success payload before it reaches the UI', async () => {
    const fetch = vi.fn<FetchLike>(async () => new Response(JSON.stringify(success({ value: 3, leaked: 'unexpected' })), { status: 200, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ fetch });

    await expect(client.get('/api/v1/example', ResultSchema)).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE', category: 'protocol' } satisfies Partial<SafeError>);
  });
});
