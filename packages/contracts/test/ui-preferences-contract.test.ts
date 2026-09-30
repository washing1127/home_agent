import { describe, expect, it } from 'vitest';
import {
  AvatarAssetViewSchema,
  ReplaceAvatarRequestSchema,
  UiPreferencesViewSchema,
  UpdateUiPreferencesRequestSchema,
  parseOrThrow,
} from '../src';

const memberAvatar = {
  id: '01994100-0000-7000-8000-000000000101',
  purpose: 'member',
  contentUrl: '/api/v1/avatar-assets/01994100-0000-7000-8000-000000000101/content?v=1',
  version: 1,
} as const;

describe('PWA UI preference contracts', () => {
  it('accepts the four font scales and rejects unknown fields or invalid versions', () => {
    for (const fontScale of ['system', 'standard', 'large', 'extra_large'] as const) {
      expect(parseOrThrow(UpdateUiPreferencesRequestSchema, { schemaVersion: 1, fontScale, expectedVersion: 1 })).toMatchObject({ fontScale });
    }
    expect(() => parseOrThrow(UpdateUiPreferencesRequestSchema, { schemaVersion: 1, fontScale: 'huge', expectedVersion: 1 })).toThrow();
    expect(() => parseOrThrow(UpdateUiPreferencesRequestSchema, { schemaVersion: 1, fontScale: 'system', expectedVersion: 0 })).toThrow();
    expect(() => parseOrThrow(UpdateUiPreferencesRequestSchema, { schemaVersion: 1, fontScale: 'system', expectedVersion: 1, extra: true })).toThrow();
  });

  it('keeps avatar purpose and replacement targets strictly bounded', () => {
    expect(parseOrThrow(AvatarAssetViewSchema, memberAvatar)).toEqual(memberAvatar);
    expect(() => parseOrThrow(AvatarAssetViewSchema, { ...memberAvatar, purpose: 'health_attachment' })).toThrow();
    expect(parseOrThrow(ReplaceAvatarRequestSchema, { schemaVersion: 1, target: 'self', assetId: memberAvatar.id, expectedVersion: 1 })).toMatchObject({ target: 'self' });
    expect(parseOrThrow(ReplaceAvatarRequestSchema, { schemaVersion: 1, target: { managedMemberId: memberAvatar.id }, assetId: memberAvatar.id, expectedVersion: 1 })).toMatchObject({ target: { managedMemberId: memberAvatar.id } });
  });

  it('requires a complete versioned preference view', () => {
    expect(parseOrThrow(UiPreferencesViewSchema, { memberAvatar, assistantAvatar: null, fontScale: 'system', version: 1 })).toMatchObject({ fontScale: 'system', version: 1 });
    expect(() => parseOrThrow(UiPreferencesViewSchema, { memberAvatar, assistantAvatar: null, fontScale: 'system' })).toThrow();
  });
});
