import { SafeError } from '../../../contracts/src/errors';
export interface ActorContext {
  readonly householdId: string;
  readonly operatorMemberId: string;
  readonly role: 'admin' | 'member';
  readonly timezone: string;
}
export function reject(code: string, category: 'permission' | 'validation' | 'conflict' = 'validation'): never {
  throw new SafeError({ code, category, retryable: false, userMessage: category === 'permission' ? '无权执行该操作。' : category === 'conflict' ? '内容已经变化，请重新确认。' : '该操作不符合记录规则。' });
}
export function assertActor(actor: ActorContext, member: { status: string; memberKind: string; role: string } | undefined): void {
  if (!member || member.status !== 'active' || member.memberKind !== 'login_capable' || member.role !== actor.role) reject('ACTOR_NOT_ACTIVE', 'permission');
}
