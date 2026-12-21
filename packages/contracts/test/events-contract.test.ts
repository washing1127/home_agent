import { expect, test } from 'vitest';
import { MessageContextRequestSchema, MessageContextSchema, MessageFavoriteSchema, MessageHistoryQuerySchema, MessageSearchRequestSchema, ConfirmationViewSchema, EventIdSchema, SseCursorHeadersSchema, SseQuerySchema, SseEnvelopeSchema, parseOrThrow } from '../src';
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
  const view = { id, entityVersion: '1', status: 'pending', summary: '体重 72.3 公斤', about: '王阿姨', editFields: [{ key: 'value', label: '数值', kind: 'number', value: '72.3', minimum: 0.1, maximum: 1000, step: 0.1, suffix: '公斤' }] };
  expect(parseOrThrow(ConfirmationViewSchema, view)).toEqual(view);
  for (const key of ['summary', 'about', 'editFields']) {
    const incomplete: Record<string, unknown> = { ...view };
    delete incomplete[key];
    expect(() => parseOrThrow(ConfirmationViewSchema, incomplete)).toThrow();
  }
});

test('history search accepts a phrase or a pair of UTC instants and never accepts identity or empty filters', () => {
  const from = '2026-12-19T16:00:00.000Z', until = '2026-12-20T16:00:00.000Z';
  for (const input of [{query:'饭后'}, {from,until}, {from,until,query:'%_ABC',cursor:'opaque',limit:20}]) {
    expect(parseOrThrow(MessageSearchRequestSchema,input)).toEqual(input);
  }
  for (const input of [{}, {cursor:'opaque'}, {query:'   '}, {query:''}, {query:'\u0000'}, {query:'多'.repeat(101)},
    {query:'饭后',from}, {until}, {from:'2026-02-30T00:00:00Z',until}, {query:'饭后',memberId:id},
    {query:'饭后',limit:101}, {query:'饭后',limit:'20'}, {query:'饭后',limit:0}]) {
    expect(()=>parseOrThrow(MessageSearchRequestSchema,input)).toThrow();
  }
});

test('history hints, bookmarks and context accept only supported flags, message IDs and page directions', () => {
  expect(parseOrThrow(MessageHistoryQuerySchema,{favorites:'1'})).toEqual({favorites:'1'});
  expect(() => parseOrThrow(MessageHistoryQuerySchema,{favorites:'true'})).toThrow();
  expect(parseOrThrow(MessageSearchRequestSchema,{favoritesOnly:true})).toEqual({favoritesOnly:true});
  expect(() => parseOrThrow(MessageSearchRequestSchema,{favoritesOnly:false})).toThrow();
  for (const favorite of [true,false]) {
    const input={messageId:id,favorite};
    expect(parseOrThrow(MessageFavoriteSchema,input)).toEqual(input);
    expect(() => parseOrThrow(MessageFavoriteSchema,{...input,memberId:id})).toThrow();
  }
  for (const invalid of [{messageId:id,favorite:'true'},{messageId:'bad',favorite:true},{messageId:id}]) {
    expect(() => parseOrThrow(MessageFavoriteSchema,invalid)).toThrow();
  }
  for (const direction of ['around','older','newer']) {
    const input={messageId:id,direction};
    expect(parseOrThrow(MessageContextRequestSchema,input)).toEqual(input);
  }
  for (const invalid of [{messageId:id,direction:'before'},{messageId:id,direction:'around',conversationId:id}]) {
    expect(() => parseOrThrow(MessageContextRequestSchema,invalid)).toThrow();
  }
  const page={items:[],hasOlder:false,hasNewer:true};
  expect(parseOrThrow(MessageContextSchema,page)).toEqual(page);
  expect(() => parseOrThrow(MessageContextSchema,{...page,hasNewer:'true'})).toThrow();
});
