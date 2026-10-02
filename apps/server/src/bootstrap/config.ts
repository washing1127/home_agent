import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  SafeError,
  parseOrThrow,
} from '@home-health/contracts';

import {
  ApplicationConfigSchema,
  type ApplicationConfig,
} from '../../../../config/schema/application.schema';

function configError(adminMessage: string, cause?: unknown): SafeError {
  return new SafeError({
    code: 'CONFIG_INVALID',
    category: 'configuration',
    retryable: false,
    userMessage: '应用配置无效。',
    adminMessage,
    cause,
  });
}

function validateProviderRoutes(config: ApplicationConfig): void {
  const instances = new Map<string, ApplicationConfig['providers'][number]>();
  for (const instance of config.providers) {
    if (instances.has(instance.instanceName)) throw configError('Provider instance names must be unique.');
    instances.set(instance.instanceName, instance);
  }

  for (const [providerType, route] of Object.entries(config.routes)) {
    if (route === undefined) continue;
    if (route.fallbacks.includes(route.preferred)) {
      throw configError('A preferred provider cannot also be a fallback.');
    }
    if (route.retry.maxDelayMs < route.retry.baseDelayMs) {
      throw configError('Provider retry maximum delay must not be less than its base delay.');
    }
    for (const instanceName of [route.preferred, ...route.fallbacks]) {
      const instance = instances.get(instanceName);
      if (instance === undefined) throw configError('A provider route references an unknown instance.');
      if (!instance.enabled) throw configError('A provider route references a disabled instance.');
      if (instance.providerType !== providerType) {
        throw configError('A provider route references an instance of the wrong type.');
      }
    }
  }
}

function validateHouseholdTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0);
  } catch {
    throw configError('The household timezone must be a recognized IANA timezone.');
  }
}

function validateHttpAuth(config: ApplicationConfig): void {
  if (config.httpAuth.rotationWindowSeconds >= config.httpAuth.sessionTtlSeconds) throw configError('The session rotation window must be shorter than the session TTL.');
  if (config.httpAuth.rotationOverlapSeconds >= config.httpAuth.rotationWindowSeconds) throw configError('The rotation overlap must be shorter than the rotation window.');
  for (const origin of config.httpAuth.allowedOrigins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch (error) {
      throw configError('Allowed origins must be exact HTTPS origins or HTTP localhost origins without paths or credentials.', error);
    }
    const allowedProtocol = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
    if (!allowedProtocol || url.origin !== origin || url.username || url.password || url.search || url.hash) {
      throw configError('Allowed origins must be exact HTTPS origins or HTTP localhost origins without paths or credentials.');
    }
  }
}

function validateAttachments(config: ApplicationConfig): void {
  if (config.attachments && !config.attachments.storageRoot.startsWith('/')) throw configError('The attachment storage root must be an absolute path.');
  if (config.avatars && !config.avatars.storageRoot.startsWith('/')) throw configError('The avatar storage root must be an absolute path.');
}

export function parseApplicationConfig(raw: string): ApplicationConfig {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch (error) {
    throw configError('Application configuration is not valid JSON.', error);
  }

  let config: ApplicationConfig;
  try {
    config = parseOrThrow(ApplicationConfigSchema, value);
  } catch (error) {
    throw configError('Application configuration failed runtime validation.', error);
  }
  validateHouseholdTimezone(config.householdTimezone);
  validateHttpAuth(config);
  validateAttachments(config);
  validateProviderRoutes(config);
  return config;
}

export async function loadApplicationConfig(filePath: string): Promise<ApplicationConfig> {
  try {
    return parseApplicationConfig(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error instanceof SafeError) throw error;
    throw configError('Application configuration could not be read.', error);
  }
}

export function resolveModelInputTokenBudget(config: ApplicationConfig): number {
  const configured = config.agent?.inputTokenBudget ?? 256_000;
  const route = config.routes.model;
  if (!route) return configured;
  const names = new Set([route.preferred, ...route.fallbacks]);
  const limits = config.providers
    .filter(provider => names.has(provider.instanceName))
    .map(provider => (provider.limits as { maxInputTokens?: unknown }).maxInputTokens)
    .filter((value): value is number => Number.isSafeInteger(value) && (value as number) > 0);
  return Math.min(configured, ...limits);
}

export function resolveAvatarConfig(config: ApplicationConfig) {
  return {
    storageRoot: config.avatars?.storageRoot ?? join(config.attachments?.storageRoot ?? '/data/attachments', 'avatars'),
    maxBytes: config.avatars?.maxBytes ?? 5 * 1024 * 1024,
    uploadRateLimitPerMinute: config.avatars?.uploadRateLimitPerMinute ?? 10,
  };
}
