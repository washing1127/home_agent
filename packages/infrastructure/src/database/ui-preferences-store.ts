import type { StoredAvatar } from '../storage/avatar-storage';
import type { Executor } from './repositories/base';
import { appendRepository, domainRecord } from './repositories/base';

export type UiPreferencesHttpIdentity = Readonly<{ householdId: string; operatorMemberId: string }>;

export function createUiPreferencesHttpStore(database: Executor) {
  const assets = appendRepository(database, 'avatar_assets');
  return {
    async createAsset(
      identity: UiPreferencesHttpIdentity,
      purpose: 'member' | 'assistant',
      stored: StoredAvatar,
    ) {
      const existing = await database.selectFrom('avatar_assets').selectAll()
        .where('household_id', '=', identity.householdId)
        .where('uploaded_by_member_id', '=', identity.operatorMemberId)
        .where('content_hash', '=', stored.sha256)
        .where('purpose', '=', purpose)
        .executeTakeFirst();
      if (existing) return domainRecord('avatar_assets', existing as unknown as Record<string, unknown>);
      return assets.create(identity.householdId, {
        uploadedByMemberId: identity.operatorMemberId,
        purpose,
        contentHash: stored.sha256,
        storageKey: stored.storageKey,
        mediaType: stored.mediaType,
        byteSize: String(stored.sizeBytes),
        width: stored.width,
        height: stored.height,
        version: stored.version,
        status: 'active',
      });
    },
    findAsset(householdId: string, assetId: string) {
      return assets.findByIdIncludingHistory(householdId, assetId);
    },
  };
}

export type UiPreferencesHttpStore = ReturnType<typeof createUiPreferencesHttpStore>;
