import { Type, type Static, type TSchema } from '@sinclair/typebox';

import {
  API_SCHEMA_VERSION,
  InstantSchema,
  MAX_ARRAY_ITEMS,
  MAX_SHORT_STRING_LENGTH,
  SafeIdentifierSchema,
  StrictObject,
  UUIDSchema,
} from './common';

export const SubmitMessageRequestSchema = StrictObject({
  schemaVersion: Type.Literal(API_SCHEMA_VERSION),
  clientMessageKey: SafeIdentifierSchema,
  text: Type.Optional(Type.String({ minLength: 1, maxLength: 16000 })),
  attachmentIds: Type.Optional(Type.Array(UUIDSchema, { minItems: 1, maxItems: 10, uniqueItems: true })),
});

export const ApiErrorCodeSchema = Type.Union([
  Type.Literal('VALIDATION_ERROR'),
  Type.Literal('AUTH_SESSION_INVALID'),
  Type.Literal('AUTH_INVALID_CREDENTIALS'),
  Type.Literal('FORBIDDEN'),
  Type.Literal('NOT_FOUND'),
  Type.Literal('IDEMPOTENCY_CONFLICT'),
  Type.Literal('STATE_CONFLICT'),
  Type.Literal('ATTACHMENT_TOO_LARGE'),
  Type.Literal('ATTACHMENT_TYPE_UNSUPPORTED'),
  Type.Literal('RATE_LIMITED'),
  Type.Literal('TEMPORARILY_UNAVAILABLE'),
]);

export const FieldErrorSchema = StrictObject({
  path: Type.String({ maxLength: MAX_SHORT_STRING_LENGTH }),
  code: SafeIdentifierSchema,
  message: Type.String({ minLength: 1, maxLength: 512 }),
});

export const ApiFailureSchema = StrictObject({
  ok: Type.Literal(false),
  error: StrictObject({
    code: ApiErrorCodeSchema,
    message: Type.String({ minLength: 1, maxLength: 512 }),
    fieldErrors: Type.Optional(Type.Array(FieldErrorSchema, { maxItems: MAX_ARRAY_ITEMS })),
    retryable: Type.Boolean(),
    retryAfterSeconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 86_400 })),
  }),
  requestId: SafeIdentifierSchema,
  serverTime: InstantSchema,
});

export function ApiSuccessSchema<T extends TSchema>(data: T) {
  return StrictObject({
    ok: Type.Literal(true),
    data,
    requestId: SafeIdentifierSchema,
    serverTime: InstantSchema,
  });
}

export function ApiResponseSchema<T extends TSchema>(data: T) {
  return Type.Union([ApiSuccessSchema(data), ApiFailureSchema]);
}

export function CursorPageSchema<T extends TSchema>(item: T) {
  return StrictObject({
    items: Type.Array(item, { maxItems: MAX_ARRAY_ITEMS }),
    nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    hasMore: Type.Boolean(),
  });
}

export type ApiErrorCode = Static<typeof ApiErrorCodeSchema>;
export type ApiFailure = Static<typeof ApiFailureSchema>;
export { API_SCHEMA_VERSION };
