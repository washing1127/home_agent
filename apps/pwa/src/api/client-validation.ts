import { FormatRegistry, type Static, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

if (!FormatRegistry.Has('date-time')) {
  FormatRegistry.Set('date-time', value => {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/.exec(value);
    if (!match) return false;
    const timestamp = Date.parse(value);
    if (Number.isNaN(timestamp)) return false;
    const parsed = new Date(timestamp);
    return parsed.getUTCFullYear() === Number(match[1])
      && parsed.getUTCMonth() + 1 === Number(match[2])
      && parsed.getUTCDate() === Number(match[3])
      && parsed.getUTCHours() === Number(match[4])
      && parsed.getUTCMinutes() === Number(match[5])
      && parsed.getUTCSeconds() === Number(match[6]);
  });
}

if (!FormatRegistry.Has('https-url')) {
  FormatRegistry.Set('https-url', value => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname.length > 0;
    } catch {
      return false;
    }
  });
}

export function parseClientValue<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) throw new Error('CLIENT_SCHEMA_VALIDATION_FAILED');
  return value as Static<T>;
}
