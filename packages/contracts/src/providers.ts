import { Type, type Static, type TSchema } from '@sinclair/typebox';

import {
  InstantSchema,
  JsonValueRef,
  MAX_SHORT_STRING_LENGTH,
  PROVIDER_SCHEMA_VERSION,
  SafeIdentifierSchema,
  SecretNameSchema,
  StrictDictionary,
  StrictObject,
} from './common';

export const ProviderTypeSchema = Type.Union([
  Type.Literal('model'),
  Type.Literal('speech_to_text'),
  Type.Literal('text_to_speech'),
  Type.Literal('vision'),
  Type.Literal('document'),
  Type.Literal('notification'),
  Type.Literal('nutrition'),
  Type.Literal('weather'),
  Type.Literal('place'),
]);

export const ProviderErrorCategorySchema = Type.Union([
  Type.Literal('network'),
  Type.Literal('timeout'),
  Type.Literal('rate_limited'),
  Type.Literal('service_unavailable'),
  Type.Literal('invalid_request'),
  Type.Literal('authentication'),
  Type.Literal('quota_exhausted'),
  Type.Literal('content_rejected'),
  Type.Literal('invalid_response'),
  Type.Literal('cancelled'),
  Type.Literal('result_unknown'),
  Type.Literal('internal_adapter_error'),
]);

export const ProviderUsageSchema = StrictObject({
  inputTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  outputTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  cachedInputTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  audioSeconds: Type.Optional(Type.Number({ minimum: 0 })),
  imageCount: Type.Optional(Type.Integer({ minimum: 0 })),
  documentPages: Type.Optional(Type.Integer({ minimum: 0 })),
  characters: Type.Optional(Type.Integer({ minimum: 0 })),
  providerReportedCost: Type.Optional(Type.String({ maxLength: 64 })),
});

export const ProviderCallMetadataSchema = StrictObject({
  schemaVersion: Type.Literal(PROVIDER_SCHEMA_VERSION),
  providerType: ProviderTypeSchema,
  providerInstance: SafeIdentifierSchema,
  serviceOrModel: Type.String({ minLength: 1, maxLength: MAX_SHORT_STRING_LENGTH }),
  providerRequestId: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_SHORT_STRING_LENGTH })),
  startedAt: InstantSchema,
  finishedAt: InstantSchema,
  latencyMs: Type.Number({ minimum: 0 }),
  usage: Type.Optional(ProviderUsageSchema),
  estimatedCost: Type.Optional(StrictObject({
    amount: Type.String({ minLength: 1, maxLength: 64 }),
    currency: Type.String({ minLength: 3, maxLength: 8 }),
    pricingVersion: SafeIdentifierSchema,
  })),
  cache: Type.Optional(StrictObject({
    cacheable: Type.Boolean(),
    validUntil: Type.Optional(InstantSchema),
  })),
});

export const ProviderErrorSchema = StrictObject({
  category: ProviderErrorCategorySchema,
  code: SafeIdentifierSchema,
  retryable: Type.Boolean(),
  switchProviderAllowed: Type.Boolean(),
  retryAfterMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 86_400_000 })),
  safeMessage: Type.String({ minLength: 1, maxLength: 512 }),
  providerStatus: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })),
});

export function ProviderResultSchema<T extends TSchema>(value: T) {
  return Type.Union([
    StrictObject({
      ok: Type.Literal(true),
      value,
      metadata: ProviderCallMetadataSchema,
    }),
    StrictObject({
      ok: Type.Literal(false),
      error: ProviderErrorSchema,
      metadata: ProviderCallMetadataSchema,
    }),
  ]);
}

export const ProviderInstanceConfigSchema = StrictObject({
  instanceName: SafeIdentifierSchema,
  providerType: ProviderTypeSchema,
  adapterName: SafeIdentifierSchema,
  enabled: Type.Boolean(),
  endpoint: Type.Optional(Type.String({ minLength: 1, maxLength: 2048, format: 'https-url' })),
  serviceOrModel: Type.String({ minLength: 1, maxLength: MAX_SHORT_STRING_LENGTH }),
  secretRefs: StrictDictionary(SafeIdentifierSchema, SecretNameSchema, { maxProperties: 16 }),
  capabilities: JsonValueRef,
  limits: JsonValueRef,
  pricingRef: Type.Optional(SafeIdentifierSchema),
});

export type ProviderType = Static<typeof ProviderTypeSchema>;
export type ProviderError = Static<typeof ProviderErrorSchema>;
export type ProviderInstanceConfig = Static<typeof ProviderInstanceConfigSchema>;
export { PROVIDER_SCHEMA_VERSION };
