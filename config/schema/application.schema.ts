import { Type, type Static } from '@sinclair/typebox';

import {
  APPLICATION_CONFIG_SCHEMA_VERSION,
  ProviderInstanceConfigSchema,
  SafeIdentifierSchema,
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
  providers: Type.Array(ProviderInstanceConfigSchema, { maxItems: 64 }),
  routes: ProviderRoutesSchema,
});

export type ApplicationConfig = Static<typeof ApplicationConfigSchema>;
export type ProviderRouteConfig = Static<typeof ProviderRouteConfigSchema>;
