import { expect, test } from 'vitest';
import { ACTION_PAYLOAD_SCHEMAS, HealthEventTimeSchema, TemporalValueSchema } from '../src/actions';
import { parseOrThrow } from '../src/common';

const time = { originalExpression: '晚上', precision: 'day', localDate: '2026-12-07', timezone: 'Asia/Shanghai' };
test('localDate is confined to health event occurrence schemas', () => {
  expect(parseOrThrow(HealthEventTimeSchema, time)).toEqual(time);
  expect(() => parseOrThrow(TemporalValueSchema, time)).toThrow();
  const payload = { relatedMemberRefs: ['member-1'], eventKind: 'diet', occurredAt: time, eventState: 'occurred', statementKind: 'self_report', detailsSchemaVersion: 1, details: { text: '虚构晚餐' } };
  expect(() => parseOrThrow(ACTION_PAYLOAD_SCHEMAS['health_event.record'], payload)).not.toThrow();
  const commonEvent = { relatedMemberRefs: payload.relatedMemberRefs, eventKind: payload.eventKind, occurredAt: time, statementKind: payload.statementKind, detailsSchemaVersion: 1, details: payload.details };
  expect(() => parseOrThrow(ACTION_PAYLOAD_SCHEMAS['health_event.composite_record'], { commonEvent, memberDetails: [{ memberRef: 'member-1', occurredAt: time, detailSchemaVersion: 1, details: {} }] })).not.toThrow();
  expect(() => parseOrThrow(ACTION_PAYLOAD_SCHEMAS['health_event.correct'], { target: { targetRef: 'event-1', expectedVersion: 1 }, correctionReason: '虚构更正', replace: { occurredAt: time } })).not.toThrow();
});
test.each(['2026-2-7', '昨天', '2026-12-07T00:00:00Z'])('localDate rejects malformed calendar syntax: %s', localDate => {
  expect(() => parseOrThrow(HealthEventTimeSchema, { ...time, localDate })).toThrow();
});

test('localDate requires day precision and timezone before a model action can run', () => {
  expect(() => parseOrThrow(HealthEventTimeSchema, { ...time, precision: 'instant' })).toThrow();
  expect(() => parseOrThrow(HealthEventTimeSchema, { ...time, timezone: undefined })).toThrow();
});
