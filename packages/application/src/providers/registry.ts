import { Value } from '@sinclair/typebox/value';
import { SafeError, type ProviderInstanceConfig, type ProviderType } from '@home-health/contracts';
import { createHash } from 'node:crypto';
import type { ProviderRegistration, ProviderRoutes, RegisteredProvider, SecretResolverLike } from './types';

function error(code: string, message: string): SafeError { return new SafeError({ code, category: 'configuration', retryable: false, userMessage: '外部服务配置不可用。', adminMessage: message }); }
function stable(value: unknown): string { return createHash('sha256').update(canonical(value)).digest('hex').slice(0, 24); }
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

export class ProviderRegistry {
  readonly snapshotId: string;
  readonly #providers: ReadonlyMap<string, RegisteredProvider>;
  readonly routes: Readonly<ProviderRoutes>;
  private constructor(snapshotId: string, providers: Map<string, RegisteredProvider>, routes: ProviderRoutes) { this.snapshotId = snapshotId; this.#providers = providers; this.routes = deepFreeze(routes); }
  static async build(input: { registrations: ProviderRegistration[]; instances: ProviderInstanceConfig[]; routes: ProviderRoutes; secrets: SecretResolverLike; snapshotId?: string }): Promise<ProviderRegistry> {
    const registrations = new Map<string, ProviderRegistration>();
    for (const item of input.registrations) { const key = `${item.providerType}:${item.adapterName}`; if (registrations.has(key)) throw error('PROVIDER_REGISTRATION_DUPLICATE', `Duplicate Provider registration '${item.adapterName}'.`); registrations.set(key, item); }
    const providers = new Map<string, RegisteredProvider>();
    const safeInstances = structuredClone(input.instances), safeRoutes = structuredClone(input.routes);
    const snapshotId = `${input.snapshotId ?? 'provider'}-${stable({ instances: safeInstances, routes: safeRoutes, registrations: input.registrations.map(({ providerType, adapterName, adapterVersion }) => ({ providerType, adapterName, adapterVersion })) })}`;
    for (const config of safeInstances) {
      if (providers.has(config.instanceName)) throw error('PROVIDER_INSTANCE_DUPLICATE', `Duplicate Provider instance '${config.instanceName}'.`);
      const registration = registrations.get(`${config.providerType}:${config.adapterName}`);
      if (!registration) throw error('PROVIDER_ADAPTER_UNKNOWN', `Unknown Provider adapter '${config.adapterName}'.`);
      if (!Value.Check(registration.capabilitiesSchema, config.capabilities) || !Value.Check(registration.limitsSchema, config.limits)) throw error('PROVIDER_CONFIG_INVALID', `Invalid configuration for Provider '${config.instanceName}'.`);
      const expected = [...registration.requiredSecretSlots].sort(), actual = Object.keys(config.secretRefs).sort();
      if (expected.join('\0') !== actual.join('\0')) throw error('PROVIDER_SECRET_INVALID', `Invalid Secret slots for Provider '${config.instanceName}'.`);
      const secrets: Record<string, Awaited<ReturnType<SecretResolverLike['getRequired']>>> = {};
      try { for (const slot of expected) secrets[slot] = await input.secrets.getRequired(config.secretRefs[slot]!); } catch { throw error('PROVIDER_SECRET_INVALID', `A logical Secret for Provider '${config.instanceName}' is unavailable.`); }
      let provider: unknown;
      try { provider = await registration.create({ config: deepFreeze(config), secrets: Object.freeze(secrets) }); }
      catch { throw error('PROVIDER_ADAPTER_INIT_FAILED', `Provider '${config.instanceName}' could not be initialized.`); }
      providers.set(config.instanceName, { config: deepFreeze(config), registration, provider, configId: `${snapshotId}.${config.instanceName}.${stable({ adapterVersion: registration.adapterVersion, config })}` });
    }
    for (const [type, route] of Object.entries(safeRoutes) as [ProviderType, NonNullable<ProviderRoutes[ProviderType]>][]) {
      const names = [route.preferred, ...route.fallbacks];
      if (new Set(names).size !== names.length) throw error('PROVIDER_ROUTE_INVALID', `Provider route '${type}' contains duplicates.`);
      for (const name of names) { const instance = providers.get(name); if (!instance) throw error('PROVIDER_INSTANCE_UNKNOWN', `Unknown Provider instance '${name}'.`); if (!instance.config.enabled || instance.config.providerType !== type) throw error('PROVIDER_ROUTE_TYPE_MISMATCH', `Provider '${name}' is invalid for route '${type}'.`); }
    }
    return new ProviderRegistry(snapshotId, providers, safeRoutes);
  }
  get(instanceName: string): RegisteredProvider | undefined { return this.#providers.get(instanceName); }
  candidates(type: ProviderType, required: Readonly<Record<string, unknown>> = {}): RegisteredProvider[] { const route = this.routes[type]; if (!route) return []; return [route.preferred, ...route.fallbacks].map(name => this.#providers.get(name)!).filter(item => matches(item.config.capabilities, required)); }
}
function deepFreeze<T>(value: T): T { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child); } return value; }
function matches(actual: unknown, required: Readonly<Record<string, unknown>>): boolean { if (!actual || typeof actual !== 'object') return Object.keys(required).length === 0; return Object.entries(required).every(([key, value]) => canonical((actual as Record<string, unknown>)[key]) === canonical(value)); }
