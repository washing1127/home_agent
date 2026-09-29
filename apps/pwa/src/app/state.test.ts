import type { Static } from '@sinclair/typebox';
import { CurrentConversationStateSchema, type SseEnvelope } from '@home-health/contracts';
import { describe, expect, test } from 'vitest';
import { createPwaState } from './state';

type CurrentConversationState = Static<typeof CurrentConversationStateSchema>;

const ids = { conversation: '018f3a90-0000-7000-8000-000000000010', run: '018f3a90-0000-7000-8000-000000000011' };
const snapshot: CurrentConversationState = { conversation: { id: ids.conversation, latestSequenceNo: '1', processingVersion: '1', eventWatermark: '4' }, activeRuns: [{ id: ids.run, triggerMessageId: '018f3a90-0000-7000-8000-000000000012', status: 'queued', processingVersion: '1', userMessageKey: 'saved_waiting', entityVersion: '3' }], attachments: [], confirmations: [] };
const progress = (eventId: string, version: string, status: 'queued' | 'calling_model'): SseEnvelope => ({ schemaVersion: 1, eventId, eventType: 'agent_run_progress', occurredAt: '2026-09-20T00:00:00Z', conversationId: ids.conversation, entityVersion: version, payload: { runId: ids.run, status } });

describe('PWA state', () => {
  test('does not allow an older entity version or duplicate event to overwrite newer state', () => {
    const state = createPwaState();
    state.applySnapshot(snapshot);

    expect(state.applyEvent(progress('5', '4', 'calling_model')).applied).toBe(true);
    expect(state.applyEvent(progress('6', '2', 'queued')).applied).toBe(false);
    expect(state.applyEvent(progress('5', '5', 'queued')).applied).toBe(false);

    expect(state.view().activeRuns).toEqual([expect.objectContaining({ id: ids.run, status: 'calling_model', entityVersion: '4' })]);
    expect(state.lastEventId()).toBe('6');
  });

  test('does not allow an equal entity version with different payload to overwrite state', () => {
    const state = createPwaState();
    state.applySnapshot(snapshot);
    expect(state.applyEvent(progress('5', '3', 'calling_model')).applied).toBe(false);
    expect(state.view().activeRuns[0]?.status).toBe('queued');
  });

  test('marks resync as required without clearing existing conversation state', () => {
    const state = createPwaState();
    state.applySnapshot(snapshot);
    const result = state.applyEvent({ schemaVersion: 1, eventId: '7', eventType: 'resync_required', occurredAt: '2026-09-20T00:00:00Z', payload: { reason: 'cursor_expired', watermark: '7' } });

    expect(result).toEqual({ applied: true, resyncRequired: true });
    expect(state.view()).toMatchObject({ resyncRequired: true, conversation: { id: ids.conversation }, activeRuns: [expect.objectContaining({ id: ids.run })] });
  });

  test('ignores legacy reminder events in the v1 client runtime', () => {
    const state = createPwaState();
    state.applySnapshot(snapshot);
    const event = { schemaVersion: 1, eventId: '8', eventType: 'reminder_changed', occurredAt: '2026-09-20T00:00:00Z', conversationId: ids.conversation, entityVersion: '1', payload: { reminderId: 'legacy', status: 'triggered' } } as unknown as SseEnvelope;
    expect(state.applyEvent(event)).toEqual({ applied: false, resyncRequired: false });
  });
});
