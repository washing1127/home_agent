import { Type } from '@sinclair/typebox';
import { parseOrThrow, SafeIdentifierSchema, StrictObject, UUIDSchema } from '../../../contracts/src/common';
import { toSafeError } from '../../../contracts/src/errors';
import type { ActorContext } from '../../../domain/src';
import { activeActor, ownedConversation, type ServiceDependencies } from '../ports/context';
const MessageInput = StrictObject({ conversationId: UUIDSchema, clientMessageKey: SafeIdentifierSchema, contentType: Type.Literal('text'), text: Type.String({ minLength: 1, maxLength: 16000 }) });
export function createMessageIngress(dependencies: ServiceDependencies) {
  return { async prepare(actorInput: ActorContext, input: unknown) {
    try {
      const message = parseOrThrow(MessageInput, input);
      return await dependencies.unitOfWork(async (r) => {
        const actor = await activeActor(r, actorInput);
        await ownedConversation(r, actor, message.conversationId);
        return { ...message, householdId: actor.householdId, operatorMemberId: actor.operatorMemberId };
      });
    } catch (error) { throw toSafeError(error); }
  } };
}
export type MessageIngress = ReturnType<typeof createMessageIngress>;
