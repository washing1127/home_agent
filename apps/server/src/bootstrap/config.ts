import { readFile } from 'node:fs/promises';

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
