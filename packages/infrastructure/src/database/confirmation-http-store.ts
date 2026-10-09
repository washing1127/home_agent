import { sql, type Kysely } from 'kysely';
import { v7 } from 'uuid';
import { createConfirmationService } from '@home-health/application';
import { ActionProposalSchema, parseOrThrow, SafeError, type ActionProposal } from '../../../contracts/src';
import { appendMemberEvent } from './event-store';
import { createRepositories } from './repositories';
import type { DatabaseSchema } from './schema';
import { isValidMeasurementValue, resolveMeasurementEditRule } from './measurement-edit-rules';

export type ConfirmationHttpIdentity = Readonly<{ householdId: string; operatorMemberId: string; sessionId: string; role: 'admin' | 'member'; timezone: string }>;
type ResolveInput={clientActionKey:string;decision:'approve'}|{clientActionKey:string;decision:'reject'}|{clientActionKey:string;decision:'modify';fields:{value:number}};
type ConfirmationPayload=Extract<ActionProposal,{action:'confirmation.resolve'}>['payload'];
function modifiedProposal(request:{display_snapshot_json:unknown},input:Extract<ResolveInput,{decision:'modify'}>):ConfirmationPayload{
  const snapshot=request.display_snapshot_json;
  const candidate=snapshot&&typeof snapshot==='object'&&!Array.isArray(snapshot)?(snapshot as {proposal?:unknown}).proposal:undefined;
  const original=parseOrThrow(ActionProposalSchema,candidate);
  if(original.action!=='health_event.record'||original.payload.eventKind!=='measurement'||!original.payload.details||typeof original.payload.details!=='object'||Array.isArray(original.payload.details))throw new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'这条记录暂不支持表单修改。'});
  const rule=resolveMeasurementEditRule(original.payload.details);
  if(!rule||!isValidMeasurementValue(rule,input.fields.value))throw new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'数值不符合这类测量记录的范围。'});
  return{confirmationRef:'',decision:'modify',modifiedPayload:{...original.payload,details:{...original.payload.details,value:input.fields.value}}};
}
const responseText=(input:ResolveInput)=>input.decision==='approve'?'确认记录':input.decision==='reject'?'不记录':`修改确认记录：${input.fields.value}`;
export function createConfirmationHttpStore(db: Kysely<DatabaseSchema>) {
  return { resolve(identity: ConfirmationHttpIdentity, confirmationId: string, input: ResolveInput) {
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
        await tx.insertInto('messages').values({id:messageId,household_id:identity.householdId,conversation_id:conversation.id,sequence_no:sequence,role:'user',operator_member_id:identity.operatorMemberId,content_type:'text',original_text:responseText(input),reply_to_message_id:null,assistant_status:null,submitted_via_session_id:identity.sessionId,client_message_key:input.clientActionKey}).execute();
        await tx.updateTable('conversations').set({next_sequence:(BigInt(sequence)+1n).toString(),processing_version:(BigInt(conversation.processing_version)+1n).toString(),last_message_at:new Date()}).where('id','=',conversation.id).execute();
        message=await tx.selectFrom('messages').selectAll().where('id','=',messageId).executeTakeFirstOrThrow();
      }
      let source=await tx.selectFrom('source_items').selectAll().where('household_id','=',identity.householdId).where('message_id','=',message.id).executeTakeFirst();
      if(!source) source=await tx.insertInto('source_items').values({id:v7(),household_id:identity.householdId,source_kind:'user_confirmation',message_id:message.id,attachment_id:null,attachment_derivative_id:null,tool_call_id:null,audit_event_id:null,location_json:null}).returningAll().executeTakeFirstOrThrow();
      const payload=input.decision==='modify'?{...modifiedProposal(request,input),confirmationRef:confirmationId}:{confirmationRef:confirmationId,decision:input.decision};
      const proposal:ActionProposal={proposalKey:input.clientActionKey,action:'confirmation.resolve',actionVersion:1,sourceRefs:[source.id],payload};
      const service=createConfirmationService({newId:v7,now:()=>new Date(),unitOfWork:work=>work(repositories)});
      const receipt=await service.execute({householdId:identity.householdId,operatorMemberId:identity.operatorMemberId,role:identity.role,timezone:identity.timezone},{proposal,idempotencyKey:input.clientActionKey,conversationId:conversation.id,sourceMessageId:message.id,runId:message.id});
      const status=input.decision==='approve'?'confirmed' as const:input.decision==='modify'?'modified' as const:'rejected' as const;
      if(!replay){await appendMemberEvent(tx,{householdId:identity.householdId,memberId:identity.operatorMemberId},{eventType:'message_saved',conversationId:conversation.id,payload:{messageId:message.id}});await appendMemberEvent(tx,{householdId:identity.householdId,memberId:identity.operatorMemberId},{eventType:'confirmation_changed',conversationId:conversation.id,entityVersion:message.sequence_no,payload:{confirmationId,status}});}
      return {confirmationId,status,messageId:message.id,receipt};
    });
  }};
}
