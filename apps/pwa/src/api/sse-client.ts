import { EventCursorSchema, SseEnvelopeSchema, SseEventTypeSchema, type SseEnvelope, type SseEventType } from '@home-health/contracts';
import { parseClientValue } from './client-validation';

export interface EventSourceLike {
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
}

export type SseClientOptions = Readonly<{
  createEventSource?: (url: string) => EventSourceLike;
  onEvent: (event: SseEnvelope) => void;
  onCursor?: (eventId: string) => void;
  onResyncRequired?: (payload: { reason: 'cursor_invalid' | 'cursor_expired' | 'authorization_scope_changed'; watermark: string }) => void;
  onSessionRevoked?: () => void;
  onIgnoredEvent?: (eventType: string) => void;
  onProtocolError?: () => void;
  onTransportError?: () => void;
  onOpen?: () => void;
  lastEventId?: string;
}>;

const eventTypes = new Set(parseClientValue(SseEventTypeSchema, 'message_saved') && ['message_saved', 'agent_run_progress', 'attachment_progress', 'reply_started', 'reply_chunk', 'reply_completed', 'reply_superseded', 'confirmation_changed', 'memory_changed', 'reminder_changed', 'tts_changed', 'resync_required', 'session_revoked'] as SseEventType[]);

export function createSseClient(options: SseClientOptions) {
  const factory = options.createEventSource ?? ((url: string) => new EventSource(url));
  let source: EventSourceLike | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let cursor = options.lastEventId === undefined ? undefined : parseClientValue(EventCursorSchema, options.lastEventId);
  const seen = new Set<string>();

  const reconnectFrom = (watermark: string) => {
    cursor = watermark;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = undefined; }
    if (!source) return;
    source.close();
    source = undefined;
    queueMicrotask(connect);
  };

  const consume = (announcedType: string, raw: unknown): { applied: boolean } => {
    if (!eventTypes.has(announcedType as SseEventType)) { options.onIgnoredEvent?.(announcedType); return { applied: false }; }
    let event: SseEnvelope;
    try { event = parseClientValue(SseEnvelopeSchema, raw) as SseEnvelope; } catch { options.onProtocolError?.(); return { applied: false }; }
    if (event.eventType !== announcedType) { options.onProtocolError?.(); return { applied: false }; }
    options.onOpen?.();
    if (seen.has(event.eventId)) return { applied: false };
    seen.add(event.eventId);
    if (seen.size > 1_000) seen.delete(seen.values().next().value as string);
    if (event.eventType === 'resync_required') {
      const payload = event.payload as { reason: 'cursor_invalid' | 'cursor_expired' | 'authorization_scope_changed'; watermark: string };
      options.onResyncRequired?.(payload);
      reconnectFrom(payload.watermark);
    }
    else if (event.eventType === 'session_revoked') options.onSessionRevoked?.();
    else options.onEvent(event);
    if (event.eventType !== 'resync_required' && (cursor === undefined || BigInt(event.eventId) > BigInt(cursor))) { cursor = event.eventId; options.onCursor?.(cursor); }
    return { applied: true };
  };

  function connect(): void {
      if (source || stopped) return;
      const query = cursor === undefined ? '' : `?${new URLSearchParams({ lastEventId: cursor }).toString()}`;
      const connectedSource = factory(`/api/v1/events${query}`);
      source = connectedSource;
      connectedSource.addEventListener('error', () => {
        options.onTransportError?.();
        if (reconnectTimer || stopped) return;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          if (source !== connectedSource || stopped) return;
          connectedSource.close();
          source = undefined;
          connect();
        }, 1_000);
      });
      connectedSource.addEventListener('open', () => {
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = undefined; }
        options.onOpen?.();
      });
      for (const type of eventTypes) connectedSource.addEventListener(type, event => { try { consume(type, JSON.parse(event.data)); } catch { options.onProtocolError?.(); } });
  }

  return {
    start(): void { stopped = false; connect(); },
    reconnect(): void {
      if (stopped) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      source?.close();
      source = undefined;
      connect();
    },
    stop(): void { stopped = true; if (reconnectTimer) clearTimeout(reconnectTimer); reconnectTimer = undefined; source?.close(); source = undefined; },
    consume,
    lastEventId(): string | undefined { return cursor; },
  };
}
