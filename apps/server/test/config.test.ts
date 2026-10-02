import { readFile } from 'node:fs/promises';

import { describe, expect, test } from 'vitest';

import { APPLICATION_CONFIG_SCHEMA_VERSION } from '@home-health/contracts';
import { parseApplicationConfig, resolveAvatarConfig, resolveModelInputTokenBudget } from '../src/bootstrap/config';
import { workerContextBudgetLimits } from '../src/entrypoints/worker';

function providerRouteConfig(fallbacks: string[]) {
  return {
    schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
    householdTimezone: 'Asia/Shanghai',
    databaseUrlSecretRef: 'database.connection.url',
    httpAuth: { allowedOrigins:['https://health.example.invalid'],sessionTtlSeconds:7776000,rotationWindowSeconds:604800,rotationOverlapSeconds:300,lastSeenThrottleSeconds:300,previewRateLimitPerMinute:30,redeemRateLimitPerMinute:10,rotationSecretRef:'auth.rotation.secret' },
    providers: [
      {
        instanceName: 'primary-model',
        providerType: 'model',
        adapterName: 'fictional-model-adapter',
        enabled: true,
        serviceOrModel: 'fictional-primary',
        secretRefs: { apiKey: 'provider.primary.api_key' },
        capabilities: {},
        limits: {},
      },
      {
        instanceName: 'speech',
        providerType: 'speech_to_text',
        adapterName: 'fictional-speech-adapter',
        enabled: true,
        serviceOrModel: 'fictional-speech',
        secretRefs: { apiKey: 'provider.speech.api_key' },
        capabilities: {},
        limits: {},
      },
    ],
    routes: {
      model: {
        preferred: 'primary-model',
        fallbacks,
        retry: { maxAttemptsPerProvider: 2, baseDelayMs: 100, maxDelayMs: 1_000 },
        circuit: { failureThreshold: 3, cooldownMs: 30_000, probeLimit: 1 },
      },
    },
  };
}

describe('application configuration', () => {
  test('derives private avatar defaults from attachment storage and validates explicit overrides', () => {
    const attachments = { storageRoot: '/srv/private/attachments', maxBytes: 1024, allowedMediaTypes: ['image/png'] };
    const raw = { ...providerRouteConfig([]), attachments };
    expect(resolveAvatarConfig(parseApplicationConfig(JSON.stringify(raw)))).toEqual({ storageRoot: '/srv/private/attachments/avatars', maxBytes: 5 * 1024 * 1024, uploadRateLimitPerMinute: 10 });
    const configured = { ...raw, avatars: { storageRoot: '/srv/private/avatars', maxBytes: 2048, uploadRateLimitPerMinute: 7 } };
    expect(resolveAvatarConfig(parseApplicationConfig(JSON.stringify(configured)))).toEqual({ storageRoot: '/srv/private/avatars', maxBytes: 2048, uploadRateLimitPerMinute: 7 });
    expect(() => parseApplicationConfig(JSON.stringify({ ...configured, avatars: { ...configured.avatars, storageRoot: 'relative/avatars' } }))).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  });
  test('defaults the model input budget to 256k and caps it to every routed model capability', () => {
    const raw = providerRouteConfig([]);
    raw.providers[0]!.limits = { maxInputTokens: 128_000 };
    expect(resolveModelInputTokenBudget(parseApplicationConfig(JSON.stringify(raw)))).toBe(128_000);

    const configured = { ...raw, agent: { inputTokenBudget: 96_000 } };
    expect(resolveModelInputTokenBudget(parseApplicationConfig(JSON.stringify(configured)))).toBe(96_000);
    expect(workerContextBudgetLimits(96_000)).toEqual({ maxCandidates: 50, maxDetails: 20, maxBytes: 384_000, maxTokens: 96_000 });
  });

  test('uses the smallest routed model limit so fallback never receives an oversized context', () => {
    const raw = providerRouteConfig(['backup-model']);
    raw.providers.push({ ...raw.providers[0]!, instanceName: 'backup-model', limits: { maxInputTokens: 64_000 } });
    const configured = { ...raw, agent: { inputTokenBudget: 256_000 } };
    expect(resolveModelInputTokenBudget(parseApplicationConfig(JSON.stringify(configured)))).toBe(64_000);
  });

  test('loads the checked-in non-secret example with ordered provider fallbacks', async () => {
    const raw = await readFile(new URL('../../../config/examples/application.example.json', import.meta.url), 'utf8');
    const config = parseApplicationConfig(raw);

    expect(config.schemaVersion).toBe(APPLICATION_CONFIG_SCHEMA_VERSION);
    expect(config.providers.map(({ instanceName }) => instanceName)).toEqual([
      'primary-model',
      'backup-model',
      'family-speech',
    ]);
    expect(config.routes.model?.fallbacks).toEqual(['backup-model']);
    expect(JSON.stringify(config)).not.toMatch(/sk-[A-Za-z0-9]|api[_-]?key\s*[=:]\s*[A-Za-z0-9]/i);
  });

  test('rejects unknown fields and does not coerce configuration types', () => {
    expect(() => parseApplicationConfig(JSON.stringify({
      schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
      householdTimezone: 'Asia/Shanghai',
      providers: [],
      routes: {},
      unknown: true,
    }))).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID' }));

    expect(() => parseApplicationConfig(JSON.stringify({
      schemaVersion: String(APPLICATION_CONFIG_SCHEMA_VERSION),
      householdTimezone: 'Asia/Shanghai',
      providers: [],
      routes: {},
    }))).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  });

  test('rejects a missing provider fallback instance', () => {
    expect(() => parseApplicationConfig(JSON.stringify(providerRouteConfig(['missing-model'])))).toThrowError(
      expect.objectContaining({
        code: 'CONFIG_INVALID',
        adminMessage: 'A provider route references an unknown instance.',
      }),
    );
  });

  test('rejects a duplicate provider fallback instance', () => {
    expect(() => parseApplicationConfig(JSON.stringify(providerRouteConfig(['speech', 'speech'])))).toThrowError(
      expect.objectContaining({ code: 'CONFIG_INVALID' }),
    );
  });

  test('rejects a provider fallback instance of the wrong type', () => {
    expect(() => parseApplicationConfig(JSON.stringify(providerRouteConfig(['speech'])))).toThrowError(
      expect.objectContaining({
        code: 'CONFIG_INVALID',
        adminMessage: 'A provider route references an instance of the wrong type.',
      }),
    );
  });

  test('rejects key-like secret values where a logical secret name is required', () => {
    expect(() => parseApplicationConfig(JSON.stringify({
      schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
      householdTimezone: 'Asia/Shanghai',
      providers: [{
        instanceName: 'primary-model',
        providerType: 'model',
        adapterName: 'fictional-model-adapter',
        enabled: true,
        serviceOrModel: 'fictional-primary',
        secretRefs: { credential: 'sk-this-is-not-a-logical-name' },
        capabilities: {},
        limits: {},
      }],
      routes: {},
    }))).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  });

  test('rejects nonexistent IANA timezones', () => {
    expect(() => parseApplicationConfig(JSON.stringify({
      schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
      householdTimezone: 'Mars/Olympus_Mons',
      providers: [],
      routes: {},
    }))).toThrowError(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  });

  test('accepts recognized IANA timezones containing offset digits', () => {
    expect(parseApplicationConfig(JSON.stringify({
      schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
      householdTimezone: 'Etc/GMT+8',
      databaseUrlSecretRef: 'database.connection.url',
      httpAuth: { allowedOrigins:['https://health.example.invalid'],sessionTtlSeconds:7776000,rotationWindowSeconds:604800,rotationOverlapSeconds:300,lastSeenThrottleSeconds:300,previewRateLimitPerMinute:30,redeemRateLimitPerMinute:10,rotationSecretRef:'auth.rotation.secret' },
      providers: [],
      routes: {},
    })).householdTimezone).toBe('Etc/GMT+8');
  });

  test('allows exact localhost HTTP origins for an SSH-tunneled preproduction browser', () => {
    const config = providerRouteConfig([]);
    config.httpAuth.allowedOrigins = ['http://localhost:3000'];

    expect(parseApplicationConfig(JSON.stringify(config)).httpAuth.allowedOrigins).toEqual([
      'http://localhost:3000',
    ]);
  });

  test.each([
    'http://127.0.0.1:3000',
    'http://192.168.0.104:3000',
    'http://health.example.invalid',
    'http://localhost:3000/path',
    'http://user:password@localhost:3000',
  ])('rejects non-localhost or non-origin HTTP value %s', (origin) => {
    const config = providerRouteConfig([]);
    config.httpAuth.allowedOrigins = [origin];

    expect(() => parseApplicationConfig(JSON.stringify(config))).toThrowError(
      expect.objectContaining({ code: 'CONFIG_INVALID' }),
    );
  });

  test('requires provider endpoints to be valid HTTPS URLs', () => {
    const config = {
      schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
      householdTimezone: 'Asia/Shanghai',
      databaseUrlSecretRef: 'database.connection.url',
      httpAuth: { allowedOrigins:['https://health.example.invalid'],sessionTtlSeconds:7776000,rotationWindowSeconds:604800,rotationOverlapSeconds:300,lastSeenThrottleSeconds:300,previewRateLimitPerMinute:30,redeemRateLimitPerMinute:10,rotationSecretRef:'auth.rotation.secret' },
      providers: [{
        instanceName: 'primary-model',
        providerType: 'model',
        adapterName: 'fictional-model-adapter',
        enabled: true,
        endpoint: 'https://',
        serviceOrModel: 'fictional-primary',
        secretRefs: {},
        capabilities: {},
        limits: {},
      }],
      routes: {},
    };

    expect(() => parseApplicationConfig(JSON.stringify(config))).toThrowError(
      expect.objectContaining({ code: 'CONFIG_INVALID' }),
    );
    config.providers[0]!.endpoint = 'https://api.example.test/v1';
    expect(parseApplicationConfig(JSON.stringify(config)).providers[0]?.endpoint).toBe(
      'https://api.example.test/v1',
    );
  });
});
