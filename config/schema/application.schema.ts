import { Type, type Static } from '@sinclair/typebox';

import {
  APPLICATION_CONFIG_SCHEMA_VERSION,
  ProviderInstanceConfigSchema,
  SafeIdentifierSchema,
  SecretNameSchema,
  StrictObject,
} from '../../packages/contracts/src/index';

export const ProviderRouteConfigSchema = StrictObject({
  preferred: SafeIdentifierSchema,
  fallbacks: Type.Array(SafeIdentifierSchema, { maxItems: 16, uniqueItems: true }),
  retry: StrictObject({
    maxAttemptsPerProvider: Type.Integer({ minimum: 1, maximum: 10 }),
    baseDelayMs: Type.Integer({ minimum: 0, maximum: 3_600_000 }),
    maxDelayMs: Type.Integer({ minimum: 0, maximum: 3_600_000 }),
  }),
  circuit: StrictObject({
    failureThreshold: Type.Integer({ minimum: 1, maximum: 1_000 }),
    cooldownMs: Type.Integer({ minimum: 1, maximum: 86_400_000 }),
    probeLimit: Type.Integer({ minimum: 1, maximum: 100 }),
  }),
});

export const ProviderRoutesSchema = StrictObject({
  model: Type.Optional(ProviderRouteConfigSchema),
  speech_to_text: Type.Optional(ProviderRouteConfigSchema),
  text_to_speech: Type.Optional(ProviderRouteConfigSchema),
  vision: Type.Optional(ProviderRouteConfigSchema),
  document: Type.Optional(ProviderRouteConfigSchema),
  notification: Type.Optional(ProviderRouteConfigSchema),
  nutrition: Type.Optional(ProviderRouteConfigSchema),
  weather: Type.Optional(ProviderRouteConfigSchema),
  place: Type.Optional(ProviderRouteConfigSchema),
});

export const ApplicationConfigSchema = StrictObject({
  schemaVersion: Type.Literal(APPLICATION_CONFIG_SCHEMA_VERSION),
  householdTimezone: Type.String({ minLength: 1, maxLength: 64 }),
  databaseUrlSecretRef: SecretNameSchema,
  providers: Type.Array(ProviderInstanceConfigSchema, { maxItems: 64 }),
  routes: ProviderRoutesSchema,
  agent: Type.Optional(StrictObject({
    inputTokenBudget: Type.Integer({ minimum: 1_024, maximum: 1_000_000 }),
  })),
  httpAuth: StrictObject({
    allowedOrigins: Type.Array(Type.String({ format: 'https-url', maxLength: 2048 }), { minItems: 1, maxItems: 8, uniqueItems: true }),
    sessionTtlSeconds: Type.Integer({ minimum: 3600, maximum: 31_536_000 }),
    rotationWindowSeconds: Type.Integer({ minimum: 60, maximum: 2_592_000 }),
    rotationOverlapSeconds: Type.Integer({ minimum: 10, maximum: 3600 }),
    lastSeenThrottleSeconds: Type.Integer({ minimum: 10, maximum: 86_400 }),
    previewRateLimitPerMinute: Type.Integer({ minimum: 1, maximum: 1000 }),
    redeemRateLimitPerMinute: Type.Integer({ minimum: 1, maximum: 100 }),
    sseMaxConnectionsPerSession: Type.Optional(Type.Integer({ minimum: 1, maximum: 16 })),
    sseHeartbeatSeconds: Type.Optional(Type.Integer({ minimum: 5, maximum: 300 })),
    ssePollSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 60 })),
    sseSessionRevalidateSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 300 })),
    rotationSecretRef: SecretNameSchema,
  }),
  attachments: Type.Optional(StrictObject({
    storageRoot: Type.String({ minLength: 1, maxLength: 1024 }),
    maxBytes: Type.Integer({ minimum: 1, maximum: 104857600 }),
    uploadRateLimitPerMinute: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
    messageRateLimitPerMinute: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
    allowedMediaTypes: Type.Array(Type.Union([Type.Literal('audio/webm'), Type.Literal('audio/mp4'), Type.Literal('image/jpeg'), Type.Literal('image/png'), Type.Literal('image/webp'), Type.Literal('application/pdf')]), { minItems: 1, uniqueItems: true }),
  })),
  avatars: Type.Optional(StrictObject({
    storageRoot: Type.String({ minLength: 1, maxLength: 1024 }),
    maxBytes: Type.Integer({ minimum: 1, maximum: 10485760 }),
    uploadRateLimitPerMinute: Type.Integer({ minimum: 1, maximum: 1000 }),
  })),
});

export type ApplicationConfig = Static<typeof ApplicationConfigSchema>;
export type ProviderRouteConfig = Static<typeof ProviderRouteConfigSchema>;
