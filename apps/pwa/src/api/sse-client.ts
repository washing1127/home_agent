import { EventCursorSchema, SseEnvelopeSchema, SseEventTypeSchema, parseOrThrow, type SseEnvelope, type SseEventType } from '@home-health/contracts';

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

const eventTypes = new Set(parseOrThrow(SseEventTypeSchema, 'message_saved') && ['message_saved', 'agent_run_progress', 'attachment_progress', 'reply_started', 'reply_chunk', 'reply_completed', 'reply_superseded', 'confirmation_changed', 'memory_changed', 'reminder_changed', 'tts_changed', 'resync_required', 'session_revoked'] as SseEventType[]);

export function createSseClient(options: SseClientOptions) {
  const factory = options.createEventSource ?? ((url: string) => new EventSource(url));
  let source: EventSourceLike | undefined;
  let cursor = options.lastEventId === undefined ? undefined : parseOrThrow(EventCursorSchema, options.lastEventId);
  const seen = new Set<string>();

  const consume = (announcedType: string, raw: unknown): { applied: boolean } => {
    if (!eventTypes.has(announcedType as SseEventType)) { options.onIgnoredEvent?.(announcedType); return { applied: false }; }
    let event: SseEnvelope;
    try { event = parseOrThrow(SseEnvelopeSchema, raw) as SseEnvelope; } catch { options.onProtocolError?.(); return { applied: false }; }
    if (event.eventType !== announcedType) { options.onProtocolError?.(); return { applied: false }; }
    if (seen.has(event.eventId)) return { applied: false };
    seen.add(event.eventId);
    if (seen.size > 1_000) seen.delete(seen.values().next().value as string);
    if (event.eventType === 'resync_required') options.onResyncRequired?.(event.payload as { reason: 'cursor_invalid' | 'cursor_expired' | 'authorization_scope_changed'; watermark: string });
    else if (event.eventType === 'session_revoked') options.onSessionRevoked?.();
    else options.onEvent(event);
    if (cursor === undefined || BigInt(event.eventId) > BigInt(cursor)) { cursor = event.eventId; if (event.eventType !== 'resync_required') options.onCursor?.(cursor); }
    return { applied: true };
  };

  return {
    start(): void {
      if (source) return;
      const query = cursor === undefined ? '' : `?${new URLSearchParams({ lastEventId: cursor }).toString()}`;
      source = factory(`/api/v1/events${query}`);
      source.addEventListener('error', () => options.onTransportError?.());
      source.addEventListener('open', () => options.onOpen?.());
      for (const type of eventTypes) source.addEventListener(type, event => { try { consume(type, JSON.parse(event.data)); } catch { options.onProtocolError?.(); } });
    },
    stop(): void { source?.close(); source = undefined; },
    consume,
    lastEventId(): string | undefined { return cursor; },
  };
}
