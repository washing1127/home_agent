import { describe, expect, it } from 'vitest';
import { createUiPreferencesService } from '../src';
import { ACTOR, fixture, IDS, NOW, newId } from './support/fake-unit-of-work';

const MEMBER_ASSET = '01994100-0000-7000-8000-000000000101';
const ASSISTANT_ASSET = '01994100-0000-7000-8000-000000000102';
const ADMIN = '01994100-0000-7000-8000-000000000103';

function setup() {
  const db = fixture();
  db.seed('members', { id: ADMIN, householdId: IDS.household, memberKind: 'login_capable', role: 'admin', displayName: '虚构管理员', preferredName: '管理员', status: 'active' });
  db.seed('avatar_assets', { id: MEMBER_ASSET, householdId: IDS.household, uploadedByMemberId: IDS.actor, purpose: 'member', contentHash: 'a'.repeat(64), storageKey: 'avatars/member.webp', mediaType: 'image/webp', byteSize: '100', width: 512, height: 512, version: 1, status: 'active' });
  db.seed('avatar_assets', { id: ASSISTANT_ASSET, householdId: IDS.household, uploadedByMemberId: IDS.actor, purpose: 'assistant', contentHash: 'b'.repeat(64), storageKey: 'avatars/assistant.webp', mediaType: 'image/webp', byteSize: '100', width: 512, height: 512, version: 1, status: 'active' });
  return { db, service: createUiPreferencesService({ unitOfWork: db.run, newId, now: () => new Date(NOW) }) };
}

describe('UiPreferencesService', () => {
  it('returns stable defaults and updates only with the expected version', async () => {
    const { service } = setup();
    await expect(service.get(ACTOR)).resolves.toMatchObject({ memberAvatar: null, assistantAvatar: null, fontScale: 'system', version: 1 });
    await expect(service.update(ACTOR, { schemaVersion: 1, fontScale: 'large', expectedVersion: 1 })).resolves.toMatchObject({ fontScale: 'large', version: 2 });
    await expect(service.update(ACTOR, { schemaVersion: 1, fontScale: 'extra_large', expectedVersion: 1 })).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('allows self and personal assistant avatars but rejects a cross-purpose asset', async () => {
    const { service } = setup();
    await expect(service.replaceAvatar(ACTOR, { schemaVersion: 1, target: 'self', assetId: MEMBER_ASSET, expectedVersion: 1 })).resolves.toMatchObject({ memberAvatar: { id: MEMBER_ASSET }, version: 2 });
    await expect(service.replaceAvatar(ACTOR, { schemaVersion: 1, target: 'assistant', assetId: ASSISTANT_ASSET, expectedVersion: 2 })).resolves.toMatchObject({ assistantAvatar: { id: ASSISTANT_ASSET }, version: 3 });
    await expect(service.replaceAvatar(ACTOR, { schemaVersion: 1, target: 'assistant', assetId: MEMBER_ASSET, expectedVersion: 3 })).rejects.toThrow();
  });

  it('requires an administrator to replace a managed member avatar', async () => {
    const { service } = setup();
    const input = { schemaVersion: 1 as const, target: { managedMemberId: IDS.child }, assetId: MEMBER_ASSET, expectedVersion: 1 };
    await expect(service.replaceAvatar(ACTOR, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.replaceAvatar({ ...ACTOR, operatorMemberId: ADMIN, role: 'admin' }, input)).resolves.toMatchObject({ id: MEMBER_ASSET, purpose: 'member' });
  });
});
