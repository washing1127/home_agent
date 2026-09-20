import { createHash } from 'node:crypto';
import type { Kysely } from 'kysely';
import { SafeError, type TtsGenerateTaskPayload } from '@home-health/application';
import { v7 as newId } from 'uuid';
import type { DatabaseSchema } from './schema';
import { appendMemberEvent } from './event-store';

export type TtsConfig={voice:string;format:string;voiceConfigVersion:string;providerServiceVersion:string};
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const unavailable=()=>new SafeError({code:'STATE_CONFLICT',category:'conflict',retryable:false,userMessage:'该回复当前不能朗读。'});

export function createTtsStore(db:Kysely<DatabaseSchema>){
 return {
  async request(input:{householdId:string;memberId:string;messageId:string;clientActionKey:string;config:TtsConfig}){
   return db.transaction().execute(async tx=>{
    const message=await tx.selectFrom('messages').innerJoin('conversations','conversations.id','messages.conversation_id')
      .select(['messages.id','messages.conversation_id','messages.original_text','messages.assistant_status','messages.assistant_visible'])
      .where('messages.household_id','=',input.householdId).where('messages.id','=',input.messageId)
      .where('conversations.owner_member_id','=',input.memberId).forUpdate('messages').executeTakeFirst();
    if(!message||message.assistant_status!=='complete'||!message.assistant_visible||message.original_text===null)throw unavailable();
    const finalTextSha256=hash(message.original_text),cacheId=newId();
    const cache=await tx.insertInto('tts_caches').values({id:cacheId,household_id:input.householdId,member_id:input.memberId,conversation_id:message.conversation_id,message_id:message.id,final_text_sha256:finalTextSha256,voice:input.config.voice,format:input.config.format,voice_config_version:input.config.voiceConfigVersion,provider_service_version:input.config.providerServiceVersion,status:'pending',mime_type:null,audio_data:null,error_category:null,completed_at:null,superseded_at:null})
      .onConflict(oc=>oc.columns(['household_id','message_id','final_text_sha256','voice_config_version','provider_service_version']).doNothing()).returningAll().executeTakeFirst()
      ?? await tx.selectFrom('tts_caches').selectAll().where('household_id','=',input.householdId).where('message_id','=',message.id).where('final_text_sha256','=',finalTextSha256).where('voice_config_version','=',input.config.voiceConfigVersion).where('provider_service_version','=',input.config.providerServiceVersion).executeTakeFirstOrThrow();
    if(cache.status==='completed')return {status:'completed' as const,cacheId:cache.id,taskId:null};
    if(cache.status==='failed')return {status:'failed' as const,cacheId:cache.id,taskId:null};
    const taskId=newId(),payload:TtsGenerateTaskPayload={messageId:message.id,finalTextSha256,voiceConfigVersion:input.config.voiceConfigVersion,providerServiceVersion:input.config.providerServiceVersion};
    const envelope={protocol:'home-health-agent/task/v1' as const,taskName:'tts.generate/v1',schemaVersion:1 as const,taskRecordId:taskId,householdId:input.householdId,payload,createdAt:new Date().toISOString(),configSnapshotId:input.config.voiceConfigVersion,trace:{}};
    const key=`${message.id}:${finalTextSha256}:${input.config.voiceConfigVersion}:${input.config.providerServiceVersion}`;
    const task=await tx.insertInto('task_records').values({id:taskId,household_id:input.householdId,task_type:'tts.generate',schema_version:1,payload_json:envelope,target_type:'message',target_id:message.id,idempotency_key:key,status:'pending_publish',boss_job_id:null,started_at:null,finished_at:null,error_category:null,progress_summary_json:null,cancellation_requested_at:null,lease_worker_id:null,lease_expires_at:null,request_fingerprint:input.clientActionKey,result_summary_json:null,publish_claim_id:null,publish_claimed_at:null})
      .onConflict(oc=>oc.columns(['household_id','task_type','idempotency_key']).doNothing()).returning('id').executeTakeFirst()
      ?? await tx.selectFrom('task_records').select('id').where('household_id','=',input.householdId).where('task_type','=','tts.generate').where('idempotency_key','=',key).executeTakeFirstOrThrow();
    return {status:'pending' as const,cacheId:cache.id,taskId:task.id};
   });
  },
  async loadCanonical(householdId:string,payload:TtsGenerateTaskPayload){
   const row=await db.selectFrom('tts_caches').innerJoin('messages','messages.id','tts_caches.message_id').select(['tts_caches.id as cacheId','tts_caches.voice','tts_caches.format','messages.original_text as text','messages.assistant_status as assistantStatus','messages.assistant_visible as visible'])
    .where('tts_caches.household_id','=',householdId).where('tts_caches.message_id','=',payload.messageId).where('tts_caches.final_text_sha256','=',payload.finalTextSha256).where('tts_caches.voice_config_version','=',payload.voiceConfigVersion).where('tts_caches.provider_service_version','=',payload.providerServiceVersion).executeTakeFirst();
   if(!row||row.assistantStatus!=='complete'||!row.visible||row.text===null||hash(row.text)!==payload.finalTextSha256){if(row)await db.updateTable('tts_caches').set({status:'superseded',superseded_at:new Date(),audio_data:null,mime_type:null}).where('id','=',row.cacheId).execute();throw unavailable();}
   return {cacheId:row.cacheId,text:row.text,voice:row.voice,format:row.format};
  },
  async complete(householdId:string,payload:TtsGenerateTaskPayload,result:{audio:Uint8Array;mimeType:string}){
   return db.transaction().execute(async tx=>{
    const message=await tx.selectFrom('messages').innerJoin('tts_caches','tts_caches.message_id','messages.id').select(['messages.original_text','messages.assistant_status','messages.assistant_visible','tts_caches.id as cacheId','tts_caches.member_id as memberId','tts_caches.conversation_id as conversationId']).where('tts_caches.household_id','=',householdId).where('tts_caches.message_id','=',payload.messageId).where('tts_caches.final_text_sha256','=',payload.finalTextSha256).where('tts_caches.voice_config_version','=',payload.voiceConfigVersion).where('tts_caches.provider_service_version','=',payload.providerServiceVersion).forUpdate('tts_caches').executeTakeFirst();
    if(!message||message.assistant_status!=='complete'||!message.assistant_visible||message.original_text===null||hash(message.original_text)!==payload.finalTextSha256){if(message)await tx.updateTable('tts_caches').set({status:'superseded',superseded_at:new Date(),audio_data:null,mime_type:null}).where('id','=',message.cacheId).execute();throw unavailable();}
    await tx.updateTable('tts_caches').set({status:'completed',audio_data:Buffer.from(result.audio),mime_type:result.mimeType,completed_at:new Date(),error_category:null}).where('id','=',message.cacheId).execute();
    await appendMemberEvent(tx,{householdId,memberId:message.memberId},{eventType:'tts_changed',conversationId:message.conversationId,entityVersion:'1',payload:{ttsId:message.cacheId,status:'completed'}});
    return message.cacheId;
   });
  },
  async fail(householdId:string,payload:TtsGenerateTaskPayload,errorCategory:string){await db.transaction().execute(async tx=>{const row=await tx.updateTable('tts_caches').set({status:'failed',error_category:errorCategory,audio_data:null,mime_type:null}).where('household_id','=',householdId).where('message_id','=',payload.messageId).where('final_text_sha256','=',payload.finalTextSha256).where('voice_config_version','=',payload.voiceConfigVersion).where('provider_service_version','=',payload.providerServiceVersion).where('status','=','pending').returning(['id','member_id','conversation_id']).executeTakeFirst();if(row)await appendMemberEvent(tx,{householdId,memberId:row.member_id},{eventType:'tts_changed',conversationId:row.conversation_id,entityVersion:'1',payload:{ttsId:row.id,status:'failed'}});});},
  async audio(householdId:string,memberId:string,messageId:string){
   const row=await db.selectFrom('tts_caches').innerJoin('messages','messages.id','tts_caches.message_id').innerJoin('conversations','conversations.id','messages.conversation_id').select(['tts_caches.audio_data as audio','tts_caches.mime_type as mimeType','tts_caches.final_text_sha256 as expected','messages.original_text as text','messages.assistant_status as assistantStatus','messages.assistant_visible as visible']).where('tts_caches.household_id','=',householdId).where('tts_caches.member_id','=',memberId).where('tts_caches.message_id','=',messageId).where('tts_caches.status','=','completed').where('conversations.owner_member_id','=',memberId).orderBy('tts_caches.created_at','desc').executeTakeFirst();
   if(!row||!row.audio||!row.mimeType||row.assistantStatus!=='complete'||!row.visible||row.text===null||hash(row.text)!==row.expected)throw unavailable();
   return {audio:row.audio,mimeType:row.mimeType};
  }
 };
}
export type TtsStore=ReturnType<typeof createTtsStore>;
