import { parseOrThrow, ReplaceAvatarRequestSchema, UpdateUiPreferencesRequestSchema, type AvatarAssetView, type UiPreferencesView } from '@home-health/contracts';
import { reject, type ActorContext } from '../../../domain/src';
import { toSafeError } from '../../../contracts/src/errors';
import { activeActor, all, type ServiceDependencies } from '../ports/context';

const viewAsset = (asset: { id: string; purpose: 'member' | 'assistant'; version: number }): AvatarAssetView => ({
  id: asset.id, purpose: asset.purpose, version: asset.version,
  contentUrl: `/api/v1/avatar-assets/${asset.id}/content?v=${asset.version}`,
});

export function createUiPreferencesService(dependencies: ServiceDependencies) {
  const get = async (inputActor: ActorContext): Promise<UiPreferencesView> => dependencies.unitOfWork(async (r) => {
    const actor = await activeActor(r, inputActor); const home = actor.householdId;
    const preferences = (await all(r.memberUiPreferences, home)).find(row => row.memberId === actor.operatorMemberId);
    const memberSetting = (await all(r.memberAvatarSettings, home)).find(row => row.memberId === actor.operatorMemberId);
    const assets = await all(r.avatarAssets, home);
    const memberAsset = assets.find(row => row.id === memberSetting?.avatarAssetId && row.status === 'active');
    const assistantAsset = assets.find(row => row.id === preferences?.assistantAvatarAssetId && row.status === 'active');
    return { memberAvatar: memberAsset ? viewAsset(memberAsset) : null, assistantAvatar: assistantAsset ? viewAsset(assistantAsset) : null, fontScale: preferences?.fontScale ?? 'system', version: preferences?.version ?? 1 };
  });
  return {
    get: async (actor: ActorContext) => { try { return await get(actor); } catch (error) { throw toSafeError(error); } },
    update: async (inputActor: ActorContext, input: unknown) => { try {
      const command = parseOrThrow(UpdateUiPreferencesRequestSchema, input);
      await dependencies.unitOfWork(async (r) => {
        const actor = await activeActor(r, inputActor); const rows = await all(r.memberUiPreferences, actor.householdId);
        const current = rows.find(row => row.memberId === actor.operatorMemberId);
        const version = current?.version ?? 1; if (version !== command.expectedVersion) reject('STATE_CONFLICT', 'conflict');
        if (current) await r.memberUiPreferences.update(actor.householdId, current.id, { fontScale: command.fontScale, version: version + 1 });
        else await r.memberUiPreferences.create(actor.householdId, { memberId: actor.operatorMemberId, assistantAvatarAssetId: null, fontScale: command.fontScale, version: 2 });
      });
      return await get(inputActor);
    } catch (error) { throw toSafeError(error); } },
    replaceAvatar: async (inputActor: ActorContext, input: unknown) => { try {
      const command = parseOrThrow(ReplaceAvatarRequestSchema, input);
      const result = await dependencies.unitOfWork(async (r) => {
        const actor = await activeActor(r, inputActor); const home = actor.householdId;
        const asset = await r.avatarAssets.findByIdIncludingHistory(home, command.assetId);
        if (!asset || asset.status !== 'active') reject('NOT_FOUND', 'permission');
        if (command.target === 'assistant' && asset.purpose !== 'assistant') reject('VALIDATION_ERROR');
        if (command.target !== 'assistant' && asset.purpose !== 'member') reject('VALIDATION_ERROR');
        if (command.target === 'assistant' || command.target === 'self') {
          if (asset.uploadedByMemberId !== actor.operatorMemberId) reject('FORBIDDEN', 'permission');
          const prefs = (await all(r.memberUiPreferences, home)).find(row => row.memberId === actor.operatorMemberId);
          const version = prefs?.version ?? 1; if (version !== command.expectedVersion) reject('STATE_CONFLICT', 'conflict');
          if (command.target === 'assistant') {
            if (prefs) await r.memberUiPreferences.update(home, prefs.id, { assistantAvatarAssetId: asset.id, version: version + 1 });
            else await r.memberUiPreferences.create(home, { memberId: actor.operatorMemberId, assistantAvatarAssetId: asset.id, fontScale: 'system', version: 2 });
          } else {
            const setting = (await all(r.memberAvatarSettings, home)).find(row => row.memberId === actor.operatorMemberId);
            if (setting) await r.memberAvatarSettings.update(home, setting.id, { avatarAssetId: asset.id, version: setting.version + 1, updatedByMemberId: actor.operatorMemberId });
            else await r.memberAvatarSettings.create(home, { memberId: actor.operatorMemberId, avatarAssetId: asset.id, version: 2, updatedByMemberId: actor.operatorMemberId });
            if (prefs) await r.memberUiPreferences.update(home, prefs.id, { version: version + 1 });
            else await r.memberUiPreferences.create(home, { memberId: actor.operatorMemberId, assistantAvatarAssetId: null, fontScale: 'system', version: 2 });
          }
          return undefined;
        }
        if (actor.role !== 'admin') reject('FORBIDDEN', 'permission');
        const member = await r.members.findByIdIncludingHistory(home, command.target.managedMemberId);
        if (!member || member.memberKind !== 'managed' || member.status !== 'active') reject('NOT_FOUND', 'permission');
        const setting = (await all(r.memberAvatarSettings, home)).find(row => row.memberId === member.id);
        const version = setting?.version ?? 1; if (version !== command.expectedVersion) reject('STATE_CONFLICT', 'conflict');
        if (setting) await r.memberAvatarSettings.update(home, setting.id, { avatarAssetId: asset.id, version: version + 1, updatedByMemberId: actor.operatorMemberId });
        else await r.memberAvatarSettings.create(home, { memberId: member.id, avatarAssetId: asset.id, version: 2, updatedByMemberId: actor.operatorMemberId });
        return viewAsset(asset);
      });
      return result ?? await get(inputActor);
    } catch (error) { throw toSafeError(error); } },
  };
}

export type UiPreferencesService = ReturnType<typeof createUiPreferencesService>;
