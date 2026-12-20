import { FamilyAvatarSchema, FamilyRequestSchema, FamilyViewSchema, SafeError } from '@home-health/contracts';
import { parseClientValue } from '../../api/client-validation';
import type { ApiClient } from '../../api/http-client';
import type { FamilyAction, FamilySnapshot } from './model';

function checkOperator(view: FamilySnapshot) {
  if (!view.members.some(m => m.id === view.operatorId && m.role === 'admin' && m.status === 'active')) {
    throw new SafeError({code:'FORBIDDEN', category:'permission', retryable:false, userMessage:'只有家庭管理员可以管理成员。'});
  }
  return view;
}

export function createFamilyApi(client: ApiClient) {
  return {
    async load(signal: AbortSignal) {
      return checkOperator(await client.get('/api/v1/family', FamilyViewSchema, signal));
    },
    async write(action: FamilyAction, expectedVersion: string, clientActionKey: string, signal: AbortSignal) {
      const body = parseClientValue(FamilyRequestSchema, {schemaVersion:1, action, expectedVersion, clientActionKey});
      return checkOperator(await client.post('/api/v1/family/actions', body, FamilyViewSchema, signal));
    },
    async avatar(memberId: string, blob: Blob, expectedVersion: string, clientActionKey: string, signal: AbortSignal) {
      parseClientValue(FamilyAvatarSchema, {memberId, expectedVersion, clientActionKey});
      if (blob.type !== 'image/webp') throw new Error('Expected WebP');
      return checkOperator(await client.postImage('/api/v1/family/members/'+memberId+'/avatar', blob, FamilyViewSchema, {
        'x-expected-version':expectedVersion, 'x-client-action-key':clientActionKey,
      }, signal));
    },
  };
}
export type FamilyApi = ReturnType<typeof createFamilyApi>;
