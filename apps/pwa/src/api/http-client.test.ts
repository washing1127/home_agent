import { Type } from '@sinclair/typebox';
import { SafeError, StrictObject } from '@home-health/contracts';
import { describe, expect, test, vi } from 'vitest';
import { ApiClient, type FetchLike } from './http-client';

const ResultSchema = StrictObject({ value: Type.String() });
const success = (data: unknown) => ({ ok: true, data, requestId: 'request-1', serverTime: '2026-09-20T00:00:00Z' });

describe('ApiClient', () => {
  test('bounds connectivity probes so a stalled network is reported unreachable', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<FetchLike>((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    const client = new ApiClient({ fetch });
    try {
      const reachable = client.isReachable(undefined, 100);
      await vi.advanceTimersByTimeAsync(100);
      await expect(reachable).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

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

  test('uses rotated CSRF tokens and ignores late rotations from an older login', async () => {
    const rotated='r'.repeat(43), next='n'.repeat(43);
    let finish!:(response:Response)=>void;
    const delayed = new Promise<Response>(resolve=>{finish=resolve;});
    const response = ()=>new Response(JSON.stringify(success({value:'ok'})), {headers:{'x-csrf-token':rotated}});
    const fetch=vi.fn<FetchLike>().mockResolvedValueOnce(response()).mockResolvedValueOnce(response())
      .mockReturnValueOnce(delayed).mockResolvedValueOnce(response());
    const client=new ApiClient({fetch,csrfToken:'original'});
    await client.get('/api/v1/scale',ResultSchema);
    await client.post('/api/v1/scale/start',{},ResultSchema);
    expect(new Headers(fetch.mock.calls[1]![1]?.headers).get('x-csrf-token')).toBe(rotated);
    const previous=client.get('/api/v1/scale',ResultSchema);
    client.setCsrfToken(next);
    finish(response());
    await previous;
    await client.post('/api/v1/scale/start',{},ResultSchema);
    expect(new Headers(fetch.mock.calls[3]![1]?.headers).get('x-csrf-token')).toBe(next);
  });

  test('strictly parses UI preferences and uploads avatar bytes with CSRF and expected version', async () => {
    const preference = { memberAvatar: null, assistantAvatar: null, fontScale: 'system', version: 1 };
    const fetch = vi.fn<FetchLike>(async () => new Response(JSON.stringify(success(preference)), { status: 200, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ fetch, csrfToken: 'csrf-token' });
    await expect(client.getUiPreferences()).resolves.toEqual(preference);
    const blob = new Blob(['fictional'], { type: 'image/png' });
    await expect(client.uploadAvatar('assistant', blob, 1)).resolves.toEqual(preference);
    const [path, init] = fetch.mock.calls[1]!;
    expect(path).toBe('/api/v1/avatars/assistant');
    expect(init?.body).toBe(blob);
    expect(new Headers(init?.headers).get('content-type')).toBe('image/png');
    expect(new Headers(init?.headers).get('x-avatar-expected-version')).toBe('1');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe('csrf-token');
  });

  test('loads, corrects and retracts a memory through the versioned API', async () => {
    const memory = { id: '20000000-0000-7000-8000-000000000301', status: 'active', version: 2, summary: '体重 71 kg', editMode: 'fields', fields: [{ key: 'value', label: '数值', kind: 'number', value: '71' }] };
    const fetch = vi.fn<FetchLike>(async () => new Response(JSON.stringify(success(memory)), { status: 200, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ fetch, csrfToken: 'csrf-token' });
    await expect(client.getMemory(memory.id)).resolves.toEqual(memory);
    await expect(client.updateMemory(memory.id, { schemaVersion: 1, expectedVersion: 2, fields: { value: '72' }, reason: '更正', clientActionKey: 'memory-correct-1' })).resolves.toEqual(memory);
    await expect(client.retractMemory(memory.id, { schemaVersion: 1, expectedVersion: 2, reason: '撤回', clientActionKey: 'memory-retract-1' })).resolves.toEqual(memory);
    expect(fetch.mock.calls.map(([path, init]) => [path, init?.method])).toEqual([
      [`/api/v1/memories/${memory.id}`, 'GET'],
      [`/api/v1/memories/${memory.id}`, 'PATCH'],
      [`/api/v1/memories/${memory.id}/retract`, 'POST'],
    ]);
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

  test('validates API responses when CSP blocks dynamic JavaScript compilation', async () => {
    const OriginalFunction = globalThis.Function;
    vi.stubGlobal('Function', function blockedDynamicCompilation() {
      throw new EvalError('unsafe-eval blocked by CSP');
    });
    const fetch = vi.fn<FetchLike>(async () => new Response(JSON.stringify(success({ value: 'safe' })), { status: 200, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ fetch });
    try {
      await expect(client.get('/api/v1/csp-safe', StrictObject({ value: Type.Literal('safe') }))).resolves.toEqual({ value: 'safe' });
    } finally {
      vi.stubGlobal('Function', OriginalFunction);
    }
  });
});

test('confirmation retries preserve the caller action key in both API operations',async()=>{
 const fetch=vi.fn<FetchLike>(async()=>{throw new Error('simulated lost response');});
 const client=new ApiClient({fetch});
 for(let i=0;i<2;i++)await expect(client.resolveConfirmation('c','same-approve-key','approve')).rejects.toBeDefined();
 for(let i=0;i<2;i++)await expect(client.modifyConfirmation('c','same-modify-key',{value:70})).rejects.toBeDefined();
 const bodies=fetch.mock.calls.map(([,init])=>JSON.parse(String(init?.body)));
 expect(bodies[0]).toEqual(bodies[1]);expect(bodies[2]).toEqual(bodies[3]);
 expect(bodies[0]).toMatchObject({clientActionKey:'same-approve-key'});
 expect(bodies[2]).toMatchObject({clientActionKey:'same-modify-key',fields:{value:70}});
});

test('reads a validated authoritative run when active-only state omits it',async()=>{
 const id='018f0f65-5c14-7d0e-8000-000000000004';
 const run={id,triggerMessageId:'018f0f65-5c14-7d0e-8000-000000000002',status:'completed',processingVersion:'2',userMessageKey:'analyzing',entityVersion:'4'};
 const fetch=vi.fn<FetchLike>(async()=>new Response(JSON.stringify(success(run)),{status:200}));
 const client=new ApiClient({fetch});expect(await client.getRun(id)).toEqual(run);
 expect(fetch.mock.calls[0]?.[0]).toBe(`/api/v1/agent-runs/${id}`);
});
