// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { messageModel, messageModels, startReconnectPolling } from './AppRuntime';

afterEach(()=>vi.useRealTimers());

test('maps server confirmation cards into authoritative UI state', () => {
  const model = messageModel({
    id: '018f47bb-3c22-7c21-8f34-1234567890ab', sequenceNo: '2', role: 'assistant',
    createdAt: '2026-09-20T10:00:00.000Z', content: { kind: 'text', text: '请确认这条记录' },
    attachments: [], deliveryState: 'saved', assistantState: 'complete',
    cards: [{ kind: 'confirmation', confirmation: { id: '018f47bb-3c22-7c21-8f34-1234567890ac', entityVersion: '3', status: 'confirmed', prompt: '确认记录虚构过敏信息' } }],
  });
  expect(model.confirmation).toEqual({ id: '018f47bb-3c22-7c21-8f34-1234567890ac', summary: '确认记录虚构过敏信息', about: '当前对话', status: 'approved' });
});

test('renders newest-first API pages in chronological chat order', () => {
  const base = { createdAt: '2026-09-20T10:00:00.000Z', attachments: [], deliveryState: 'saved' as const };
  const messages = messageModels([
    { ...base, id: '018f47bb-3c22-7c21-8f34-1234567890ac', sequenceNo: '2', role: 'assistant' as const, content: { kind: 'text' as const, text: '回复' }, assistantState: 'complete' as const, cards: [] },
    { ...base, id: '018f47bb-3c22-7c21-8f34-1234567890ab', sequenceNo: '1', role: 'user' as const, content: { kind: 'text' as const, text: '提问' } },
  ]);
  expect(messages.map(message => message.text)).toEqual(['提问', '回复']);
});

test('polls while SSE is reconnecting and stops cleanly after recovery', async () => {
  vi.useFakeTimers();
  const refresh=vi.fn(async()=>undefined),stop=startReconnectPolling(refresh,3_000);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(refresh).toHaveBeenCalledTimes(3);
  stop();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(refresh).toHaveBeenCalledTimes(3);
});

test('does not start overlapping fallback refreshes during repeated SSE failures', async () => {
  vi.useFakeTimers();
  let finish!:()=>void;
  const refresh=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),stop=startReconnectPolling(refresh,3_000);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(refresh).toHaveBeenCalledTimes(1);
  finish();await Promise.resolve();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(refresh).toHaveBeenCalledTimes(2);
  stop();
});
