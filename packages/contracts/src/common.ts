import Ajv, { type ValidateFunction } from 'ajv';
import {
  Type,
  type ObjectOptions,
  type Static,
  type TObject,
  type TProperties,
  type TSchema,
} from '@sinclair/typebox';

import { SafeError } from './errors';

export const API_SCHEMA_VERSION = 1 as const;
export const APPLICATION_CONFIG_SCHEMA_VERSION = 1 as const;
export const ACTION_SCHEMA_VERSION = 1 as const;
export const MODEL_TURN_SCHEMA_VERSION = 1 as const;
export const PROVIDER_SCHEMA_VERSION = 1 as const;
export const TASK_SCHEMA_VERSION = 1 as const;
export const TOOL_SCHEMA_VERSION = 1 as const;

export const MAX_SHORT_STRING_LENGTH = 256;
export const MAX_TEXT_LENGTH = 16_000;
export const MAX_ARRAY_ITEMS = 128;
export const MAX_RUNTIME_NESTING_DEPTH = 12;

export const UUIDSchema = Type.String({
  pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$',
  maxLength: 36,
});

export const InstantSchema = Type.String({
  format: 'date-time',
  maxLength: 35,
});

export const SafeIdentifierSchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[A-Za-z0-9][A-Za-z0-9._:/-]*(?![\\s\\S])',
});

export const SecretNameSchema = Type.String({
  minLength: 3,
  maxLength: 128,
  pattern: '^(?:[a-z][a-z0-9_-]*\\.)+[a-z][a-z0-9_-]*(?![\\s\\S])',
});

export function StrictDictionary<TKey extends TSchema, TValue extends TSchema>(
  keySchema: TKey,
  valueSchema: TValue,
  options: Omit<ObjectOptions, 'additionalProperties'> = {},
) {
  return Type.Record(keySchema, valueSchema, {
    ...options,
    propertyNames: keySchema,
    additionalProperties: false,
  });
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export const JsonValueSchema = Type.Recursive((Self) => Type.Union([
  Type.Null(),
  Type.Boolean(),
  Type.Number(),
  Type.String({ maxLength: MAX_TEXT_LENGTH }),
  Type.Array(Self, { maxItems: MAX_ARRAY_ITEMS }),
  StrictDictionary(Type.String({
    maxLength: MAX_SHORT_STRING_LENGTH,
    pattern: '^[^\\r\\n]*(?![\\s\\S])',
  }), Self, {
    maxProperties: MAX_ARRAY_ITEMS,
  }),
]), { $id: 'urn:home-health-agent:JsonValue' });

export const JsonValueRef = Type.Ref(JsonValueSchema);

export function StrictObject<T extends TProperties>(properties: T): TObject<T> {
  return Type.Object(properties, { additionalProperties: false });
}

let runtimeAjv: Ajv | undefined;

function getRuntimeAjv(): Ajv {
  if (runtimeAjv !== undefined) return runtimeAjv;
  const ajv = new Ajv({
    allErrors: true,
    coerceTypes: false,
    removeAdditional: false,
    strict: true,
    useDefaults: false,
  });
  ajv.addFormat('date-time', {
    type: 'string',
    validate: (value: string) => {
      const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/.exec(value);
      if (match === null) return false;
      const timestamp = Date.parse(value);
      if (Number.isNaN(timestamp)) return false;
      const parsed = new Date(timestamp);
      return parsed.getUTCFullYear() === Number(match[1])
        && parsed.getUTCMonth() + 1 === Number(match[2])
        && parsed.getUTCDate() === Number(match[3])
        && parsed.getUTCHours() === Number(match[4])
        && parsed.getUTCMinutes() === Number(match[5])
        && parsed.getUTCSeconds() === Number(match[6]);
    },
  });
  ajv.addFormat('https-url', {
    type: 'string',
    validate: (value: string) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.hostname.length > 0;
      } catch {
        return false;
      }
    },
  });
  ajv.addSchema(JsonValueSchema);
  runtimeAjv = ajv;
  return ajv;
}

const compiledSchemas = new WeakMap<object, ValidateFunction>();

function exceedsNestingDepth(
  value: unknown,
  depth = 0,
  ancestors = new WeakSet<object>(),
): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth > MAX_RUNTIME_NESTING_DEPTH || ancestors.has(value)) return true;
  ancestors.add(value);
  const children = Array.isArray(value) ? value : Object.values(value);
  const exceeded = children.some((child) => exceedsNestingDepth(child, depth + 1, ancestors));
  ancestors.delete(value);
  return exceeded;
}

export function parseOrThrow<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (exceedsNestingDepth(value)) {
    throw new SafeError({
      code: 'VALIDATION_ERROR',
      category: 'validation',
      retryable: false,
      userMessage: '输入格式不正确。',
      adminMessage: 'Runtime value exceeds the maximum nesting depth.',
      details: { maximumNestingDepth: MAX_RUNTIME_NESTING_DEPTH },
    });
  }
  let validate = compiledSchemas.get(schema);
  if (validate === undefined) {
    const ajv = getRuntimeAjv();
    validate = '$id' in schema && typeof schema.$id === 'string'
      ? ajv.getSchema(schema.$id) ?? ajv.compile(schema)
      : ajv.compile(schema);
    compiledSchemas.set(schema, validate);
  }
  if (validate(value)) return value as Static<T>;

  const failures = (validate.errors ?? []).slice(0, 8).map(({ instancePath, keyword }) => ({
    path: instancePath,
    keyword,
  }));
  throw new SafeError({
    code: 'VALIDATION_ERROR',
    category: 'validation',
    retryable: false,
    userMessage: '输入格式不正确。',
    adminMessage: 'Runtime schema validation failed.',
    details: { failureCount: validate.errors?.length ?? 0 },
    cause: failures,
  });
}

export type UUID = Static<typeof UUIDSchema>;
export type Instant = Static<typeof InstantSchema>;
