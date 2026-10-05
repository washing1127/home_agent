import { expect, test } from 'vitest';
import { ConfirmationViewSchema, EventIdSchema, SseCursorHeadersSchema, SseQuerySchema, SseEnvelopeSchema, parseOrThrow } from '../src';
const id = '00000000-0000-7000-8000-000000000001';

test('zero is a snapshot cursor but never a business event id', () => {
  expect(parseOrThrow(SseQuerySchema, { lastEventId: '0' })).toEqual({ lastEventId: '0' });
  expect(parseOrThrow(SseCursorHeadersSchema, { 'last-event-id': '0', accept: 'text/event-stream', origin: 'https://health.invalid' })).toMatchObject({ 'last-event-id': '0' });
  expect(() => parseOrThrow(EventIdSchema, '0')).toThrow();
  for (const cursor of ['-1', '00', '1.0', '']) expect(() => parseOrThrow(SseQuerySchema, { lastEventId: cursor })).toThrow();
});

test('completed reply accepts canonical bounded public content and rejects incomplete or unbounded payloads', () => {
  const payload = { runId: id, streamId: id, messageId: id, textSha256: 'a'.repeat(64), text: '完整回复', cards: [], assistantState: 'complete' };
  const envelope = { schemaVersion: 1, eventId: '1', eventType: 'reply_completed', occurredAt: '2026-09-20T00:00:00.000Z', entityVersion: '3', payload };
  expect(parseOrThrow(SseEnvelopeSchema, envelope)).toEqual(envelope);
  for (const key of ['text', 'cards', 'assistantState']) { const incomplete: Record<string, unknown> = { ...payload }; delete incomplete[key]; expect(() => parseOrThrow(SseEnvelopeSchema, { ...envelope, payload: incomplete })).toThrow(); }
  expect(() => parseOrThrow(SseEnvelopeSchema, { ...envelope, payload: { ...payload, text: 'a'.repeat(16_001) } })).toThrow();
  expect(() => parseOrThrow(SseEnvelopeSchema, { ...envelope, payload: { ...payload, cards: Array.from({ length: 33 }, () => ({ kind: 'status', messageKey: 'processing' })) } })).toThrow();
  expect(() => parseOrThrow(SseEnvelopeSchema, { ...envelope, payload: { ...payload, rawProvider: 'internal' } })).toThrow();
});

test('confirmation views identify the candidate, subject and safe editable fields', () => {
  const view = { id, entityVersion: '1', status: 'pending', summary: '体重 72.3 公斤', about: '王阿姨', editFields: [{ key: 'value', label: '数值', kind: 'number', value: '72.3' }, { key: 'unit', label: '单位', kind: 'unit', value: 'kg', options: [{ value: 'kg', label: '公斤' }, { value: 'g', label: '克' }] }] };
  expect(parseOrThrow(ConfirmationViewSchema, view)).toEqual(view);
  for (const key of ['summary', 'about', 'editFields']) {
    const incomplete: Record<string, unknown> = { ...view };
    delete incomplete[key];
    expect(() => parseOrThrow(ConfirmationViewSchema, incomplete)).toThrow();
  }
});
