import { expect, test } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { TtsGenerateTaskPayloadSchema } from '../src/tts';

const ids = {
  messageId: '018f4a90-7b25-7000-8000-000000000001',
  finalTextSha256: 'a'.repeat(64),
  voiceConfigVersion: 'voice-v1',
  providerServiceVersion: 'fake-tts-v1',
};

test('TTS task identifies immutable database text and rejects arbitrary text', () => {
  expect(Value.Check(TtsGenerateTaskPayloadSchema, ids)).toBe(true);
  expect(Value.Check(TtsGenerateTaskPayloadSchema, { ...ids, text: '不得进入任务的正文' })).toBe(false);
});
