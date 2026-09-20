import { sql, type Kysely } from 'kysely';
import { v7 } from 'uuid';
import { createConfirmationService } from '@home-health/application';
import type { ActionProposal } from '../../../contracts/src/actions';
import { appendMemberEvent } from './event-store';
import { createRepositories } from './repositories';
import type { DatabaseSchema } from './schema';

export type ConfirmationHttpIdentity = Readonly<{ householdId: string; operatorMemberId: string; sessionId: string; role: 'admin' | 'member'; timezone: string }>;
export function createConfirmationHttpStore(db: Kysely<DatabaseSchema>) {
  return { resolve(identity: ConfirmationHttpIdentity, confirmationId: string, input: { clientActionKey: string; decision: 'approve' | 'reject' }) {
    return db.transaction().execute(async tx => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`${identity.householdId}:confirmation:${confirmationId}`},0))`.execute(tx);
      const request = await tx.selectFrom('confirmation_requests').selectAll().where('household_id','=',identity.householdId).where('id','=',confirmationId).forUpdate().executeTakeFirstOrThrow();
      const conversation = await tx.selectFrom('conversations').selectAll().where('household_id','=',identity.householdId).where('id','=',request.conversation_id).forUpdate().executeTakeFirstOrThrow();
      const latest=await tx.selectFrom('messages').select(tx.fn.max<string>('sequence_no').as('sequence_no')).where('household_id','=',identity.householdId).where('conversation_id','=',conversation.id).executeTakeFirst();
      const sequence=(BigInt(latest?.sequence_no??'0')>=BigInt(conversation.next_sequence)?BigInt(latest?.sequence_no??'0')+1n:BigInt(conversation.next_sequence)).toString();
      const repositories = createRepositories(tx);
      let message = await tx.selectFrom('messages').selectAll().where('household_id','=',identity.householdId).where('submitted_via_session_id','=',identity.sessionId).where('client_message_key','=',input.clientActionKey).executeTakeFirst();
      const replay = message !== undefined;
      if (!message) {
        const messageId=v7();
        await tx.insertInto('messages').values({id:messageId,household_id:identity.householdId,conversation_id:conversation.id,sequence_no:sequence,role:'user',operator_member_id:identity.operatorMemberId,content_type:'text',original_text:input.decision==='approve'?'确认记录':'不记录',reply_to_message_id:null,assistant_status:null,submitted_via_session_id:identity.sessionId,client_message_key:input.clientActionKey}).execute();
        await tx.updateTable('conversations').set({next_sequence:(BigInt(sequence)+1n).toString(),processing_version:(BigInt(conversation.processing_version)+1n).toString(),last_message_at:new Date()}).where('id','=',conversation.id).execute();
        message=await tx.selectFrom('messages').selectAll().where('id','=',messageId).executeTakeFirstOrThrow();
      }
      let source=await tx.selectFrom('source_items').selectAll().where('household_id','=',identity.householdId).where('message_id','=',message.id).executeTakeFirst();
      if(!source) source=await tx.insertInto('source_items').values({id:v7(),household_id:identity.householdId,source_kind:'user_confirmation',message_id:message.id,attachment_id:null,attachment_derivative_id:null,tool_call_id:null,audit_event_id:null,location_json:null}).returningAll().executeTakeFirstOrThrow();
      const proposal:ActionProposal={proposalKey:input.clientActionKey,action:'confirmation.resolve',actionVersion:1,sourceRefs:[source.id],payload:{confirmationRef:confirmationId,decision:input.decision}};
      const service=createConfirmationService({newId:v7,now:()=>new Date(),unitOfWork:work=>work(repositories)});
      const receipt=await service.execute({householdId:identity.householdId,operatorMemberId:identity.operatorMemberId,role:identity.role,timezone:identity.timezone},{proposal,idempotencyKey:input.clientActionKey,conversationId:conversation.id,sourceMessageId:message.id,runId:message.id});
      if(!replay){await appendMemberEvent(tx,{householdId:identity.householdId,memberId:identity.operatorMemberId},{eventType:'message_saved',conversationId:conversation.id,payload:{messageId:message.id}});await appendMemberEvent(tx,{householdId:identity.householdId,memberId:identity.operatorMemberId},{eventType:'confirmation_changed',conversationId:conversation.id,entityVersion:message.sequence_no,payload:{confirmationId,status:input.decision==='approve'?'confirmed':'rejected'}});}
      return {confirmationId,status:input.decision==='approve'?'confirmed' as const:'rejected' as const,messageId:message.id,receipt};
    });
  }};
}
