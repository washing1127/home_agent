import type { SseEnvelope } from '@home-health/contracts';
import { describe, expect, test, vi } from 'vitest';
import { createSseClient, type EventSourceLike } from './sse-client';

const ids = { run: '018f3a90-0000-7000-8000-000000000001', stream: '018f3a90-0000-7000-8000-000000000002' };
const event = (eventId = '8'): SseEnvelope => ({ schemaVersion: 1, eventId, eventType: 'reply_started', occurredAt: '2026-09-20T00:00:00Z', entityVersion: '2', payload: { runId: ids.run, streamId: ids.stream } });

class FakeEventSource implements EventSourceLike {
  readonly listeners = new Map<string, (event: MessageEvent<string>) => void>();
  close = vi.fn();
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) { this.listeners.set(type, listener); }
  emit(type: string, payload: unknown) { this.listeners.get(type)?.({ data: JSON.stringify(payload) } as MessageEvent<string>); }
}

describe('SSE client', () => {
  test('uses the persisted cursor for the first SSE request and de-duplicates replay', () => {
    const source = new FakeEventSource();
    const open = vi.fn(() => source);
    const received = vi.fn();
    const client = createSseClient({ createEventSource: open, onEvent: received, lastEventId: '7' });

    client.start();
    source.emit('reply_started', event());
    source.emit('reply_started', event());

    expect(open).toHaveBeenCalledWith('/api/v1/events?lastEventId=7');
    expect(received).toHaveBeenCalledTimes(1);
    expect(client.lastEventId()).toBe('8');
  });

  test('requests resync for cursor expiration and ignores a future event type safely', () => {
    const source = new FakeEventSource();
    const resync = vi.fn();
    const ignored = vi.fn();
    const client = createSseClient({ createEventSource: () => source, onEvent: vi.fn(), onResyncRequired: resync, onIgnoredEvent: ignored });

    client.consume('future_event', { schemaVersion: 1, eventId: '9', eventType: 'future_event', occurredAt: '2026-09-20T00:00:00Z', payload: {} });
    client.consume('resync_required', { schemaVersion: 1, eventId: '10', eventType: 'resync_required', occurredAt: '2026-09-20T00:00:00Z', payload: { reason: 'cursor_expired', watermark: '10' } });

    expect(ignored).toHaveBeenCalledWith('future_event');
    expect(resync).toHaveBeenCalledWith({ reason: 'cursor_expired', watermark: '10' });
  });

  test('reports transport failure and recovery so the app can refresh while SSE reconnects', () => {
    const source = new FakeEventSource();
    const onTransportError = vi.fn(), onOpen = vi.fn();
    const client = createSseClient({ createEventSource: () => source, onEvent: vi.fn(), onTransportError, onOpen });
    client.start();
    source.emit('error', {});
    source.emit('open', {});
    expect(onTransportError).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
