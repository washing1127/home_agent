// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { messageModel } from './AppRuntime';

test('maps server confirmation cards into authoritative UI state', () => {
  const model = messageModel({
    id: '018f47bb-3c22-7c21-8f34-1234567890ab', sequenceNo: '2', role: 'assistant',
    createdAt: '2026-09-20T10:00:00.000Z', content: { kind: 'text', text: '请确认这条记录' },
    attachments: [], deliveryState: 'saved', assistantState: 'complete',
    cards: [{ kind: 'confirmation', confirmation: { id: '018f47bb-3c22-7c21-8f34-1234567890ac', entityVersion: '3', status: 'confirmed', prompt: '确认记录虚构过敏信息' } }],
  });
  expect(model.confirmation).toEqual({ id: '018f47bb-3c22-7c21-8f34-1234567890ac', summary: '确认记录虚构过敏信息', about: '当前对话', status: 'approved' });
});
