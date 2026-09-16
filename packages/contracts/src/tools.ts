import { Type, type Static } from '@sinclair/typebox';

import {
  InstantSchema,
  JsonValueRef,
  MAX_ARRAY_ITEMS,
  SafeIdentifierSchema,
  StrictObject,
  TOOL_SCHEMA_VERSION,
} from './common';

import { SafeErrorSchema } from './actions';

export const ToolRequestSchema = StrictObject({
  requestKey: SafeIdentifierSchema,
  tool: SafeIdentifierSchema,
  toolVersion: Type.Integer({ minimum: 1, maximum: 255 }),
  arguments: JsonValueRef,
  dependsOn: Type.Optional(Type.Array(SafeIdentifierSchema, {
    maxItems: MAX_ARRAY_ITEMS,
    uniqueItems: true,
  })),
  reasonCode: SafeIdentifierSchema,
});

const ToolResultBase = {
  schemaVersion: Type.Literal(TOOL_SCHEMA_VERSION),
  requestKey: SafeIdentifierSchema,
  toolCallRef: SafeIdentifierSchema,
  evidenceRefs: Type.Array(SafeIdentifierSchema, { maxItems: MAX_ARRAY_ITEMS, uniqueItems: true }),
  retrievedAt: InstantSchema,
  validUntil: Type.Optional(InstantSchema),
};

export const ToolExecutionResultSchema = Type.Union([
  StrictObject({
    ...ToolResultBase,
    status: Type.Literal('succeeded'),
    data: Type.Optional(JsonValueRef),
  }),
  StrictObject({
    ...ToolResultBase,
    status: Type.Union([Type.Literal('failed'), Type.Literal('timed_out')]),
    error: SafeErrorSchema,
  }),
  StrictObject({
    ...ToolResultBase,
    status: Type.Union([Type.Literal('cancelled'), Type.Literal('stale')]),
    error: Type.Optional(SafeErrorSchema),
  }),
]);

export type ToolRequest = Static<typeof ToolRequestSchema>;
export type ToolExecutionResult = Static<typeof ToolExecutionResultSchema>;
export { TOOL_SCHEMA_VERSION };
