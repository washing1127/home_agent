import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { inspect } from 'node:util';

import {
  SafeError,
  SecretNameSchema,
  parseOrThrow,
} from '@home-health/contracts';

export type SecretName = string;

export type SecretSource =
  | { kind: 'environment'; variableName: string }
  | { kind: 'file'; relativePath: string };

export class SecretValue {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return '[REDACTED]';
  }

  toJSON(): string {
    return '[REDACTED]';
  }

  [inspect.custom](): string {
    return '[REDACTED]';
  }
}

export interface SecretResolver {
  getRequired(name: SecretName): Promise<SecretValue>;
  getOptional(name: SecretName): Promise<SecretValue | undefined>;
}

export type FileEnvironmentSecretResolverOptions = {
  controlledRoot: string;
  sources: Readonly<Record<string, SecretSource>>;
  environment?: Readonly<Record<string, string | undefined>>;
};

function secretError(
  code: 'SECRET_NOT_FOUND' | 'SECRET_READ_FAILED' | 'SECRET_EMPTY' | 'SECRET_PATH_INVALID',
  logicalName: string,
): SafeError {
  return new SafeError({
    code,
    category: 'configuration',
    retryable: false,
    userMessage: '服务凭据配置不可用。',
    adminMessage: `Secret '${logicalName}' could not be resolved.`,
    details: { secretName: logicalName },
  });
}

function secretNameError(): SafeError {
  return new SafeError({
    code: 'SECRET_NAME_INVALID',
    category: 'configuration',
    retryable: false,
    userMessage: '服务凭据配置不可用。',
    adminMessage: 'A secret logical name is invalid.',
  });
}

function secretSourceError(): SafeError {
  return new SafeError({
    code: 'SECRET_SOURCE_INVALID',
    category: 'configuration',
    retryable: false,
    userMessage: '服务凭据配置不可用。',
    adminMessage: 'A secret source mapping is invalid.',
  });
}

function isValidSecretName(name: string): boolean {
  try {
    parseOrThrow(SecretNameSchema, name);
    return true;
  } catch {
    return false;
  }
}

function isSecretSource(value: unknown): value is SecretSource {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const source = value as Record<string, unknown>;
  if (source.kind === 'environment') {
    return keys.length === 2
      && keys.includes('variableName')
      && typeof source.variableName === 'string'
      && source.variableName.length <= 256
      && /^[A-Za-z_][A-Za-z0-9_]*$/.test(source.variableName);
  }
  if (source.kind === 'file') {
    return keys.length === 2
      && keys.includes('relativePath')
      && typeof source.relativePath === 'string'
      && source.relativePath.length >= 1
      && source.relativePath.length <= 4_096;
  }
  return false;
}

function copyAndValidateSources(sources: Readonly<Record<string, SecretSource>>): Readonly<Record<string, SecretSource>> {
  if (sources === null || typeof sources !== 'object' || Array.isArray(sources)) {
    throw secretSourceError();
  }
  const copied: Record<string, SecretSource> = Object.create(null) as Record<string, SecretSource>;
  for (const [logicalName, source] of Object.entries(sources)) {
    if (!isValidSecretName(logicalName) || !isSecretSource(source)) throw secretSourceError();
    copied[logicalName] = Object.freeze({ ...source });
  }
  return Object.freeze(copied);
}

function isInside(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot !== '' && !pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot);
}

function normalizeSecret(value: string, logicalName: string): SecretValue {
  const normalized = value.replace(/[\r\n]+$/u, '');
  if (normalized.trim().length === 0) throw secretError('SECRET_EMPTY', logicalName);
  return new SecretValue(normalized);
}

export class FileEnvironmentSecretResolver implements SecretResolver {
  readonly #controlledRoot: string;
  readonly #sources: Readonly<Record<string, SecretSource>>;
  readonly #environment: Readonly<Record<string, string | undefined>>;

  constructor(options: FileEnvironmentSecretResolverOptions) {
    this.#controlledRoot = options.controlledRoot;
    this.#sources = copyAndValidateSources(options.sources);
    this.#environment = Object.freeze({ ...(options.environment ?? process.env) });
  }

  async getRequired(name: SecretName): Promise<SecretValue> {
    const value = await this.getOptional(name);
    if (value === undefined) throw secretError('SECRET_NOT_FOUND', name);
    return value;
  }

  async getOptional(name: SecretName): Promise<SecretValue | undefined> {
    if (!isValidSecretName(name)) throw secretNameError();
    const source = this.#sources[name];
    if (source === undefined) return undefined;
    if (source.kind === 'environment') {
      const value = this.#environment[source.variableName];
      if (value === undefined) throw secretError('SECRET_NOT_FOUND', name);
      return normalizeSecret(value, name);
    }
    return this.#readControlledFile(name, source.relativePath);
  }

  async #readControlledFile(logicalName: string, relativePath: string): Promise<SecretValue> {
    try {
      if (isAbsolute(relativePath)) throw secretError('SECRET_PATH_INVALID', logicalName);
      const root = await realpath(this.#controlledRoot);
      const candidate = resolve(root, relativePath);
      if (!isInside(root, candidate)) throw secretError('SECRET_PATH_INVALID', logicalName);
      const resolvedFile = await realpath(candidate);
      if (!isInside(root, resolvedFile)) throw secretError('SECRET_PATH_INVALID', logicalName);
      return normalizeSecret(await readFile(resolvedFile, 'utf8'), logicalName);
    } catch (error) {
      if (error instanceof SafeError) throw error;
      throw secretError('SECRET_READ_FAILED', logicalName);
    }
  }

  toJSON(): string {
    return '[REDACTED]';
  }

  [inspect.custom](): string {
    return 'FileEnvironmentSecretResolver [REDACTED]';
  }
}
