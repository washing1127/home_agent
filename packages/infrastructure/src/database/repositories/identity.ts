import { type Executor, mutableRepository, appendRepository } from './base';
export function createIdentityRepositories(database: Executor) {
  return {
    members: mutableRepository(database, 'members', ["memberKind", "role", "displayName", "preferredName", "status"]),
    memberProfileRecords: mutableRepository(database, 'member_profile_records', ["currentVersionId", "status"]),
    memberProfileVersions: appendRepository(database, 'member_profile_versions'),
    invitations: mutableRepository(database, 'invitations', ["usedAt", "revokedAt"]),
    devices: mutableRepository(database, 'devices', ["displayName", "lastSeenAt", "status", "revokedAt", "revokedByMemberId"]),
    deviceSessions: mutableRepository(database, 'device_sessions', ["lastSeenAt", "revokedAt", "revokedByMemberId"]),
    avatarAssets: mutableRepository(database, 'avatar_assets', ['status', 'version']),
    memberAvatarSettings: mutableRepository(database, 'member_avatar_settings', ['avatarAssetId', 'version', 'updatedByMemberId']),
    memberUiPreferences: mutableRepository(database, 'member_ui_preferences', ['assistantAvatarAssetId', 'fontScale', 'version']),
  };
}
