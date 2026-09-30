import { Type, type Static } from '@sinclair/typebox';
import { API_SCHEMA_VERSION, StrictObject, UUIDSchema } from './common';

export const FontScaleSchema = Type.Union([
  Type.Literal('system'), Type.Literal('standard'), Type.Literal('large'), Type.Literal('extra_large'),
]);
export const AvatarPurposeSchema = Type.Union([Type.Literal('member'), Type.Literal('assistant')]);
export const AvatarAssetViewSchema = StrictObject({
  id: UUIDSchema,
  purpose: AvatarPurposeSchema,
  contentUrl: Type.String({ minLength: 1, maxLength: 512 }),
  version: Type.Integer({ minimum: 1 }),
});
export const UiPreferencesViewSchema = StrictObject({
  memberAvatar: Type.Union([AvatarAssetViewSchema, Type.Null()]),
  assistantAvatar: Type.Union([AvatarAssetViewSchema, Type.Null()]),
  fontScale: FontScaleSchema,
  version: Type.Integer({ minimum: 1 }),
});
export const UpdateUiPreferencesRequestSchema = StrictObject({
  schemaVersion: Type.Literal(API_SCHEMA_VERSION),
  fontScale: FontScaleSchema,
  expectedVersion: Type.Integer({ minimum: 1 }),
});
export const ReplaceAvatarRequestSchema = StrictObject({
  schemaVersion: Type.Literal(API_SCHEMA_VERSION),
  target: Type.Union([
    Type.Literal('self'), Type.Literal('assistant'),
    StrictObject({ managedMemberId: UUIDSchema }),
  ]),
  assetId: UUIDSchema,
  expectedVersion: Type.Integer({ minimum: 1 }),
});

export type FontScale = Static<typeof FontScaleSchema>;
export type AvatarAssetView = Static<typeof AvatarAssetViewSchema>;
export type UiPreferencesView = Static<typeof UiPreferencesViewSchema>;
export type UpdateUiPreferencesRequest = Static<typeof UpdateUiPreferencesRequestSchema>;
export type ReplaceAvatarRequest = Static<typeof ReplaceAvatarRequestSchema>;
