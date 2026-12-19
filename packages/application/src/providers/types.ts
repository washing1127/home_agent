import type { TSchema } from '@sinclair/typebox';
import type { ProviderError, ProviderInstanceConfig, ProviderType } from '@home-health/contracts';
export type { ProviderError, ProviderType } from '@home-health/contracts';

export type SecretValueLike = { reveal(): string };
export type SecretResolverLike = { getRequired(name: string): Promise<SecretValueLike> };
export type ProviderRoute = { preferred: string; fallbacks: string[]; retry: { maxAttemptsPerProvider: number; baseDelayMs: number; maxDelayMs: number }; circuit: { failureThreshold: number; cooldownMs: number; probeLimit: number } };
export type ProviderRoutes = Partial<Record<ProviderType, ProviderRoute>>;
export type ProviderRegistration = { providerType: ProviderType; adapterName: string; adapterVersion: string; capabilitiesSchema: TSchema; limitsSchema: TSchema; requiredSecretSlots: readonly string[]; create(input: { config: ProviderInstanceConfig; secrets: Readonly<Record<string, SecretValueLike>> }): unknown | Promise<unknown> };
export type RegisteredProvider = { config: Readonly<ProviderInstanceConfig>; registration: ProviderRegistration; provider: unknown; configId: string };
export type ProviderCallContext = { householdId: string; runId?: string; taskRecordId?: string; configSnapshotId: string; purpose: string; idempotencyKey: string; deadlineAt: string; signal: AbortSignal; trace: { requestId: string; parentCallId?: string } };
export type ProviderAttemptContext = ProviderCallContext & { providerCallId: string; attemptNo: number; idempotencyKey: string };
export type ProviderMetadata = { schemaVersion: 1; providerType: ProviderType; providerInstance: string; serviceOrModel: string; providerRequestId?: string; startedAt: string; finishedAt: string; latencyMs: number; usage?: Record<string, unknown>; estimatedCost?: { amount: string; currency: string; pricingVersion: string } };
export type ProviderResult<T> = ({ ok: true; value: T; metadata: ProviderMetadata } | { ok: false; error: ProviderError; metadata: ProviderMetadata }) & { providerCallId?: string };
export type AuditBegin = { callId: string; householdId: string; runId?: string; taskRecordId?: string; providerType: ProviderType; instanceName: string; providerConfigId: string; serviceName: string; purpose: string; attemptNo: number; startedAt: Date };
export type AuditFinish = { status: 'succeeded' | 'failed' | 'cancelled' | 'unknown'; finishedAt: Date; durationMs: number; usage?: Record<string, unknown>; estimatedCost?: string; currency?: string; pricingVersion?: string; httpStatus?: number; errorCategory?: string; cancellationRequested: boolean; responseAuditRef?: string };
export interface ProviderCallAuditStore { begin(input: AuditBegin): Promise<string>; finish(callId: string, terminal: AuditFinish): Promise<boolean> }

export type DialogueMessage = { role: 'user' | 'assistant'; content: string }
  | { role: 'system'; content: import('../agent/turn-reminders').DecisionReminder };
/** Use dialogue when supported. input is the complete single-message fallback. */
export type ModelRequest = Readonly<{ input: string; dialogue?: readonly DialogueMessage[]; systemPrompt?: string; operation: 'decide_next_step' | 'compose_final_response' }>;
export type ModelResponse = Readonly<{ output: string; structured?: Readonly<Record<string, unknown>> }>;
export type SpeechToTextRequest = Readonly<{ attachmentId: string; mimeType: string; language?: string }>;
export type SpeechToTextResponse = Readonly<{ transcript: string; language?: string }>;
export type TextToSpeechRequest = Readonly<{ text: string; voice: string; format: string }>;
export type TextToSpeechResponse = Readonly<{ attachmentId: string; mimeType: string }>;
export type VisionRequest = Readonly<{ attachmentId: string; requestedFields: readonly string[] }>;
export type VisionResponse = Readonly<{ fields: Readonly<Record<string, string>>; warnings: readonly string[] }>;
export type DocumentRequest = Readonly<{ attachmentId: string; mimeType: string; requestedFields: readonly string[] }>;
export type DocumentResponse = Readonly<{ pages: number; fields: Readonly<Record<string, string>>; warnings: readonly string[] }>;
export type NotificationRequest = Readonly<{ recipientId: string; templateId: string; variables: Readonly<Record<string, string>> }>;
export type NotificationResponse = Readonly<{ status: 'accepted' | 'failed' | 'unknown'; externalRef?: string }>;
export type NutritionRequest = Readonly<{ query?: string; providerRef?: string; limit?: number }>;
export type NutritionResponse = Readonly<{ items: readonly Readonly<{ providerRef: string; name: string }>[] }>;
export type WeatherRequest = Readonly<{ locationRef: string; timezone: string }>;
export type WeatherResponse = Readonly<{ observedAt: string; values: Readonly<Record<string, number>> }>;
export type PlaceRequest = Readonly<{ query?: string; providerRef?: string; limit?: number }>;
export type PlaceResponse = Readonly<{ places: readonly Readonly<{ providerRef: string; name: string }>[] }>;
export type ProviderRequest = ModelRequest | SpeechToTextRequest | TextToSpeechRequest | VisionRequest | DocumentRequest | NotificationRequest | NutritionRequest | WeatherRequest | PlaceRequest;
export interface ModelProvider { readonly providerType: 'model'; decideNextStep(request: ModelRequest, context: ProviderAttemptContext): Promise<ProviderResult<ModelResponse>>; composeFinalResponse(request: ModelRequest, context: ProviderAttemptContext): Promise<ProviderResult<ModelResponse>> }
export interface SpeechToTextProvider { readonly providerType: 'speech_to_text'; transcribe(request: SpeechToTextRequest, context: ProviderAttemptContext): Promise<ProviderResult<SpeechToTextResponse>> }
export interface TextToSpeechProvider { readonly providerType: 'text_to_speech'; synthesize(request: TextToSpeechRequest, context: ProviderAttemptContext): Promise<ProviderResult<TextToSpeechResponse>> }
export interface VisionProvider { readonly providerType: 'vision'; analyzeImage(request: VisionRequest, context: ProviderAttemptContext): Promise<ProviderResult<VisionResponse>> }
export interface DocumentProvider { readonly providerType: 'document'; analyzeDocument(request: DocumentRequest, context: ProviderAttemptContext): Promise<ProviderResult<DocumentResponse>> }
export interface NotificationProvider { readonly providerType: 'notification'; send(request: NotificationRequest, context: ProviderAttemptContext): Promise<ProviderResult<NotificationResponse>>; lookupResult(request: NotificationRequest, context: ProviderAttemptContext): Promise<ProviderResult<NotificationResponse>> }
export interface NutritionProvider { readonly providerType: 'nutrition'; searchFoods(request: NutritionRequest, context: ProviderAttemptContext): Promise<ProviderResult<NutritionResponse>>; getFoodDetails(request: NutritionRequest, context: ProviderAttemptContext): Promise<ProviderResult<NutritionResponse>> }
export interface WeatherProvider { readonly providerType: 'weather'; getCurrent(request: WeatherRequest, context: ProviderAttemptContext): Promise<ProviderResult<WeatherResponse>>; getForecast(request: WeatherRequest, context: ProviderAttemptContext): Promise<ProviderResult<WeatherResponse>>; getAlerts(request: WeatherRequest, context: ProviderAttemptContext): Promise<ProviderResult<WeatherResponse>> }
export interface PlaceProvider { readonly providerType: 'place'; searchPlaces(request: PlaceRequest, context: ProviderAttemptContext): Promise<ProviderResult<PlaceResponse>>; getPlaceDetails(request: PlaceRequest, context: ProviderAttemptContext): Promise<ProviderResult<PlaceResponse>> }
