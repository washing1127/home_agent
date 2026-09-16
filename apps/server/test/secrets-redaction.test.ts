import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { describe, expect, test } from 'vitest';

import {
  FileEnvironmentSecretResolver,
  SecretValue,
} from '../src/bootstrap/secrets';

const LEAK_MARKER = 'super-secret-value-123';

describe('SecretValue redaction', () => {
  test('never reveals its value through string, JSON, or inspection', () => {
    const secret = new SecretValue(LEAK_MARKER);

    expect(secret.reveal()).toBe(LEAK_MARKER);
    for (const output of [String(secret), JSON.stringify(secret), inspect(secret)]) {
      expect(output).not.toContain(LEAK_MARKER);
      expect(output).toContain('[REDACTED]');
    }
  });
});

describe('FileEnvironmentSecretResolver', () => {
  test('rejects invalid logical names without echoing them', async () => {
    const invalidName = 'INVALID secret name with private marker';
    const resolver = new FileEnvironmentSecretResolver({
      controlledRoot: await mkdtemp(join(tmpdir(), 'home-health-secrets-')),
      sources: {},
      environment: {},
    });

    await expect(resolver.getRequired(invalidName)).rejects.toSatisfy((error: unknown) => {
      const output = `${String(error)} ${JSON.stringify(error)} ${inspect(error)}`;
      return !output.includes(invalidName) && !output.includes('private marker');
    });
  });

  test('validates source mappings at construction without exposing rejected values', async () => {
    const root = await mkdtemp(join(tmpdir(), 'home-health-secrets-'));
    const cases = [
      {
        rejectedValue: 'PRIVATE_SOURCE_VALUE',
        source: {
          kind: 'environment',
          variableName: 'PRIVATE_SOURCE_VALUE',
          unexpected: 'PRIVATE_SOURCE_VALUE',
        },
      },
      {
        rejectedValue: '42',
        source: { kind: 'file', relativePath: 42 },
      },
    ];

    for (const { rejectedValue, source } of cases) {
      let thrown: unknown;
      try {
        new FileEnvironmentSecretResolver({
          controlledRoot: root,
          sources: { 'provider.primary.api_key': source as never },
          environment: {},
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ code: 'SECRET_SOURCE_INVALID' });
      const output = `${String(thrown)} ${JSON.stringify(thrown)} ${inspect(thrown)}`;
      expect(output).not.toContain(rejectedValue);
    }

    expect(() => new FileEnvironmentSecretResolver({
      controlledRoot: root,
      sources: null as never,
      environment: {},
    })).toThrowError(expect.objectContaining({ code: 'SECRET_SOURCE_INVALID' }));
  });

  test('defensively copies nested source mappings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'home-health-secrets-'));
    const source = { kind: 'environment' as const, variableName: 'FICTIONAL_PROVIDER_KEY' };
    const sources = { 'provider.primary.api_key': source };
    const resolver = new FileEnvironmentSecretResolver({
      controlledRoot: root,
      sources,
      environment: {
        FICTIONAL_PROVIDER_KEY: LEAK_MARKER,
        MUTATED_PROVIDER_KEY: 'wrong-value',
      },
    });

    (source as { variableName: string }).variableName = 'MUTATED_PROVIDER_KEY';
    Reflect.deleteProperty(sources, 'provider.primary.api_key');

    await expect(resolver.getRequired('provider.primary.api_key')).resolves.toSatisfy(
      (value: SecretValue) => value.reveal() === LEAK_MARKER,
    );
  });

  test('resolves environment secrets only through logical-name mappings', async () => {
    const resolver = new FileEnvironmentSecretResolver({
      controlledRoot: await mkdtemp(join(tmpdir(), 'home-health-secrets-')),
      sources: {
        'provider.primary.api_key': { kind: 'environment', variableName: 'FICTIONAL_PROVIDER_KEY' },
      },
      environment: { FICTIONAL_PROVIDER_KEY: LEAK_MARKER },
    });

    await expect(resolver.getRequired('provider.primary.api_key')).resolves.toSatisfy(
      (value: SecretValue) => value.reveal() === LEAK_MARKER,
    );
  });

  test('resolves files under the controlled root and strips a trailing newline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'home-health-secrets-'));
    await writeFile(join(root, 'provider.key'), `${LEAK_MARKER}\n`, { mode: 0o600 });
    const resolver = new FileEnvironmentSecretResolver({
      controlledRoot: root,
      sources: { 'provider.primary.api_key': { kind: 'file', relativePath: 'provider.key' } },
      environment: {},
    });

    const value = await resolver.getRequired('provider.primary.api_key');
    expect(value.reveal()).toBe(LEAK_MARKER);
  });

  test('rejects traversal and symlink escape without leaking source names or paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'home-health-secrets-'));
    const outside = await mkdtemp(join(tmpdir(), 'home-health-outside-'));
    await mkdir(join(root, 'links'));
    await writeFile(join(outside, 'escaped.key'), LEAK_MARKER);
    await symlink(join(outside, 'escaped.key'), join(root, 'links', 'escaped.key'));

    for (const source of [
      { kind: 'file' as const, relativePath: '../escaped.key' },
      { kind: 'file' as const, relativePath: 'links/escaped.key' },
    ]) {
      const resolver = new FileEnvironmentSecretResolver({
        controlledRoot: root,
        sources: { 'provider.primary.api_key': source },
        environment: {},
      });

      await expect(resolver.getRequired('provider.primary.api_key')).rejects.toSatisfy((error: unknown) => {
        const output = `${String(error)} ${JSON.stringify(error)} ${inspect(error)}`;
        return output.includes('provider.primary.api_key')
          && !output.includes(source.relativePath)
          && !output.includes(root)
          && !output.includes(outside)
          && !output.includes(LEAK_MARKER);
      });
    }
  });

  test('missing environment variables and empty secrets expose only the logical name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'home-health-secrets-'));
    await writeFile(join(root, 'empty.key'), '\n');

    const cases = [
      {
        logicalName: 'provider.missing.api_key',
        source: { kind: 'environment' as const, variableName: 'SENSITIVE_ENVIRONMENT_NAME' },
      },
      {
        logicalName: 'provider.empty.api_key',
        source: { kind: 'file' as const, relativePath: 'empty.key' },
      },
    ];

    for (const { logicalName, source } of cases) {
      const resolver = new FileEnvironmentSecretResolver({
        controlledRoot: root,
        sources: { [logicalName]: source },
        environment: {},
      });

      await expect(resolver.getRequired(logicalName)).rejects.toSatisfy((error: unknown) => {
        const output = `${String(error)} ${JSON.stringify(error)} ${inspect(error)}`;
        return output.includes(logicalName)
          && !output.includes('SENSITIVE_ENVIRONMENT_NAME')
          && !output.includes('empty.key')
          && !output.includes(root);
      });
    }
  });

  test('file read failures discard the path-bearing underlying cause', async () => {
    const root = await mkdtemp(join(tmpdir(), 'home-health-secrets-'));
    const resolver = new FileEnvironmentSecretResolver({
      controlledRoot: root,
      sources: {
        'provider.missing.file': { kind: 'file', relativePath: 'missing.key' },
      },
      environment: {},
    });

    await expect(resolver.getRequired('provider.missing.file')).rejects.toSatisfy((error: unknown) => {
      const output = `${String(error)} ${JSON.stringify(error)} ${inspect(error)}`;
      return error instanceof Error
        && !('cause' in error)
        && output.includes('provider.missing.file')
        && !output.includes('missing.key')
        && !output.includes(root);
    });
  });

  test('returns undefined for an unmapped optional logical secret', async () => {
    const resolver = new FileEnvironmentSecretResolver({
      controlledRoot: await mkdtemp(join(tmpdir(), 'home-health-secrets-')),
      sources: {},
      environment: {},
    });

    await expect(resolver.getOptional('provider.disabled.api_key')).resolves.toBeUndefined();
  });
});
