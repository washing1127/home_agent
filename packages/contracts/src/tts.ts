import { Type, type Static } from '@sinclair/typebox';
import { SafeIdentifierSchema, StrictObject, UUIDSchema } from './common';

export const TtsGenerateTaskPayloadSchema = StrictObject({
  messageId: UUIDSchema,
  finalTextSha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  voiceConfigVersion: SafeIdentifierSchema,
  providerServiceVersion: SafeIdentifierSchema,
});
export type TtsGenerateTaskPayload = Static<typeof TtsGenerateTaskPayloadSchema>;

export const TtsRequestBodySchema = StrictObject({ clientActionKey: SafeIdentifierSchema });
export type TtsRequestBody = Static<typeof TtsRequestBodySchema>;
