import type {BooheeCatalogCache} from './boohee-catalog';
import { Type } from '@sinclair/typebox';
import type { ProviderRegistration } from '@home-health/application';
import { BooheeFoodDatabaseProvider, type BooheeFoodDatabaseOptions } from './boohee';
import {
  DeepSeekDocumentPageProvider,
  DeepSeekModelProvider,
  DeepSeekVisionProvider,
  SiliconFlowSpeechToTextProvider,
  SiliconFlowTextToSpeechSynthesizer,
  WebPushNotificationProvider,
  type WebPushProviderDependencies,
} from './index';

const commonCapabilities = {
  supportsAbort: Type.Boolean(), supportsProviderIdempotency: Type.Boolean(), supportsResultLookup: Type.Boolean(), reportsUsage: Type.Boolean(), reportsCost: Type.Boolean(),
};
const limits = (extra: Record<string, ReturnType<typeof Type.Integer>>) => Type.Object({ maxRequestBytes: Type.Optional(Type.Integer({ minimum: 1 })), maxConcurrency: Type.Optional(Type.Integer({ minimum: 1 })), ...extra }, { additionalProperties: false });
const capability = (extra: Record<string, ReturnType<typeof Type.Boolean>>) => Type.Object({ ...commonCapabilities, ...extra }, { additionalProperties: false });

export type InitialCloudRegistrationDependencies = Readonly<{
  fetch?: typeof globalThis.fetch;
  modelTraceDirectory?: string;
  foodCatalogCache?: BooheeCatalogCache;
  webPush?: WebPushProviderDependencies;
}>;

export function createInitialCloudProviderRegistrations(dependencies: InitialCloudRegistrationDependencies = {}): ProviderRegistration[] {
  const model: ProviderRegistration = { providerType: 'model', adapterName: 'deepseek', adapterVersion: '1', requiredSecretSlots: ['credential'], capabilitiesSchema: capability({ supportsNativeJsonSchema: Type.Boolean(), supportsTextStreaming: Type.Boolean(), supportsImages: Type.Boolean() }), limitsSchema: limits({ maxInputTokens: Type.Integer({ minimum: 1 }), maxOutputTokens: Type.Integer({ minimum: 1 }) }), create: ({ config, secrets }) => new DeepSeekModelProvider({ instanceName: config.instanceName, model: config.serviceOrModel, apiKey: secrets.credential!, ...(config.endpoint ? { endpoint: config.endpoint } : {}), ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}), ...readOutputLimit(config.limits), ...(dependencies.modelTraceDirectory ? { modelTraceDirectory: dependencies.modelTraceDirectory } : {}) }) };
  const vision: ProviderRegistration = { providerType: 'vision', adapterName: 'deepseek-vision', adapterVersion: '1', requiredSecretSlots: ['credential'], capabilitiesSchema: capability({ supportsImages: Type.Boolean(), supportsPdf: Type.Boolean() }), limitsSchema: limits({ maxImageBytes: Type.Integer({ minimum: 1 }), maxImagesPerRequest: Type.Integer({ minimum: 1 }) }), create: ({ config, secrets }) => new DeepSeekVisionProvider({ instanceName: config.instanceName, model: config.serviceOrModel, apiKey: secrets.credential!, ...(config.endpoint ? { endpoint: config.endpoint } : {}), ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}), ...readImageLimit(config.limits) }) };
  const document: ProviderRegistration = { providerType: 'document', adapterName: 'deepseek-pdf-pages', adapterVersion: '1', requiredSecretSlots: ['credential'], capabilitiesSchema: capability({ supportsTextLocations: Type.Boolean(), supportsStructuredExtraction: Type.Boolean() }), limitsSchema: limits({ maxImageBytes: Type.Integer({ minimum: 1 }), maxPages: Type.Integer({ minimum: 1 }) }), create: ({ config, secrets }) => new DeepSeekDocumentPageProvider({ instanceName: config.instanceName, model: config.serviceOrModel, apiKey: secrets.credential!, ...(config.endpoint ? { endpoint: config.endpoint } : {}), ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}), ...readImageLimit(config.limits) }) };
  const asr: ProviderRegistration = { providerType: 'speech_to_text', adapterName: 'siliconflow-asr', adapterVersion: '1', requiredSecretSlots: ['credential'], capabilitiesSchema: capability({ supportsSegmentTimestamps: Type.Boolean(), supportsSpeakerDiarization: Type.Boolean(), supportsDialectHints: Type.Boolean() }), limitsSchema: limits({ maxAudioBytes: Type.Integer({ minimum: 1 }), maxAudioSeconds: Type.Integer({ minimum: 1 }) }), create: ({ config, secrets }) => new SiliconFlowSpeechToTextProvider({ instanceName: config.instanceName, model: config.serviceOrModel, apiKey: secrets.credential!, ...(config.endpoint ? { endpoint: config.endpoint } : {}), ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}), ...readAudioLimit(config.limits) }) };
  const tts: ProviderRegistration = { providerType: 'text_to_speech', adapterName: 'siliconflow-tts', adapterVersion: '1', requiredSecretSlots: ['credential'], capabilitiesSchema: capability({ supportsAudioStreaming: Type.Boolean() }), limitsSchema: limits({ maxCharacters: Type.Integer({ minimum: 1 }), maxAudioBytes: Type.Integer({ minimum: 1 }) }), create: ({ config, secrets }) => new SiliconFlowTextToSpeechSynthesizer({ instanceName: config.instanceName, model: config.serviceOrModel, apiKey: secrets.credential!, ...(config.endpoint ? { endpoint: config.endpoint } : {}), ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}), ...readCharacterLimit(config.limits), ...readTtsAudioLimit(config.limits) }) };
  const notification: ProviderRegistration = { providerType: 'notification', adapterName: 'standard-web-push', adapterVersion: '1', requiredSecretSlots: ['publicKey', 'privateKey'], capabilitiesSchema: capability({ supportsWebPush: Type.Boolean(), supportsDeliveryLookup: Type.Boolean() }), limitsSchema: limits({ maxPayloadBytes: Type.Integer({ minimum: 1 }) }), create: ({ config, secrets }) => { if (!dependencies.webPush) throw new Error('Web Push dependencies are unavailable'); return new WebPushNotificationProvider({ instanceName: config.instanceName, vapidSubject: dependencies.webPush.vapidSubject, publicKey: secrets.publicKey!, privateKey: secrets.privateKey!, resolveSubscription: dependencies.webPush.resolveSubscription, send: dependencies.webPush.send }); } };
  const nutrition: ProviderRegistration = {
    providerType: 'nutrition', adapterName: 'boohee-food-database', adapterVersion: '1', requiredSecretSlots: ['apiKey'],
    capabilitiesSchema: Type.Object({ supportsAbort: Type.Literal(true), supportsProviderIdempotency: Type.Literal(false), supportsResultLookup: Type.Literal(false), reportsUsage: Type.Literal(false), reportsCost: Type.Literal(false), supportsMealAnalysis: Type.Literal(true) }, { additionalProperties: false }),
    limitsSchema: Type.Object({
      maxResponseBytes: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_048_576 })),
      timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 30_000 })),
      cacheTtlMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 86_400_000 })),
      maxCacheEntries: Type.Optional(Type.Integer({ minimum: 1, maximum: 512 })),
    }, { additionalProperties: false }),
    create: ({ config, secrets }) => {
      if ((config.endpoint !== undefined && config.endpoint !== 'https://api.boohee.com') || config.serviceOrModel !== 'food-search-detail-v1') throw new Error('Unsupported Boohee service configuration.');
      return new BooheeFoodDatabaseProvider({ instanceName: config.instanceName, apiKey: secrets.apiKey!, ...(dependencies.foodCatalogCache?{catalogCache:dependencies.foodCatalogCache}:{}), ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}), ...readBooheeLimits(config.limits) });
    },
  };
  return [model, vision, document, asr, tts, notification, nutrition];
}

function readNumber(value: unknown, key: string) { const raw = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined; return typeof raw === 'number' ? raw : undefined; }
function readImageLimit(value: unknown) { const maxImageBytes = readNumber(value, 'maxImageBytes'); return maxImageBytes === undefined ? {} : { maxImageBytes }; }
function readAudioLimit(value: unknown) { const maxAudioBytes = readNumber(value, 'maxAudioBytes'); return maxAudioBytes === undefined ? {} : { maxAudioBytes }; }
function readCharacterLimit(value: unknown) { const maxCharacters = readNumber(value, 'maxCharacters'); return maxCharacters === undefined ? {} : { maxCharacters }; }
function readTtsAudioLimit(value: unknown) { const maxAudioBytes = readNumber(value, 'maxAudioBytes'); return maxAudioBytes === undefined ? {} : { maxAudioBytes }; }
function readOutputLimit(value: unknown) { const maxOutputTokens = readNumber(value, 'maxOutputTokens'); return maxOutputTokens === undefined ? {} : { maxOutputTokens }; }
function readBooheeLimits(value: unknown): Pick<BooheeFoodDatabaseOptions, 'maxResponseBytes' | 'timeoutMs' | 'cacheTtlMs' | 'maxCacheEntries'> {
  const result: { maxResponseBytes?: number; timeoutMs?: number; cacheTtlMs?: number; maxCacheEntries?: number } = {};
  for (const key of ['maxResponseBytes', 'timeoutMs', 'cacheTtlMs', 'maxCacheEntries'] as const) {
    const number = readNumber(value, key);
    if (number !== undefined) result[key] = number;
  }
  return result;
}
