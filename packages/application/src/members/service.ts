import { Type } from '@sinclair/typebox';
import { parseOrThrow, StrictObject } from '../../../contracts/src/common';
import { toSafeError } from '../../../contracts/src/errors';
import { reject, type ActorContext } from '../../../domain/src';
import { activeActor, type ServiceDependencies } from '../ports/context';
const MemberInput = StrictObject({ displayName: Type.String({ minLength: 1, maxLength: 128 }), preferredName: Type.String({ minLength: 1, maxLength: 128 }), memberKind: Type.Union([Type.Literal('managed'), Type.Literal('login_capable')]), role: Type.Literal('member') });
export function createMemberService(dependencies: ServiceDependencies) {
  return { async create(inputActor: ActorContext, input: unknown) {
    try {
      const member = parseOrThrow(MemberInput, input);
      return await dependencies.unitOfWork(async (r) => {
        const actor = await activeActor(r, inputActor);
        if (actor.role !== 'admin') reject('ADMIN_REQUIRED', 'permission');
        const created = await r.members.create(actor.householdId, { ...member, status: 'active' });
        await r.auditEvents.create(actor.householdId, { operatorMemberId: actor.operatorMemberId, operationType: 'member.create', targetType: 'member', targetId: created.id });
        return created;
      });
    } catch (error) { throw toSafeError(error); }
  } };
}
export type MemberService = ReturnType<typeof createMemberService>;
