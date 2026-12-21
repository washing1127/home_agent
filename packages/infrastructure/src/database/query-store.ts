import { summarizeExercise } from '../../../application/src/health-insights/exercise-summary';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { AgentRunViewSchema, CurrentConversationStateSchema, CurrentConversationViewSchema, MessagePageSchema, type MessageSearchRequest, MessageContextSchema, type MessageContextRequest, type MessageFavorite, MessageViewSchema, QueryCursorPayloadSchema, SafeError, parseOrThrow } from '../../../contracts/src';
import type { DatabaseSchema } from './schema';
import { publicMemberEventWatermark } from './event-store';
import { resolveMeasurementEditRule } from './measurement-edit-rules';
export type QueryIdentity=Readonly<{householdId:string;memberId:string}>;export type QueryStoreHooks=Readonly<{afterConversationRead?():Promise<void>}>;type Executor=Kysely<DatabaseSchema>|Transaction<DatabaseSchema>;type CursorPayload=Readonly<{v:1;householdId:string;memberId:string;conversationId:string;beforeSequence:string}>;
const notFound=()=>new SafeError({code:'NOT_FOUND',category:'permission',retryable:false,userMessage:'未找到该资源。'}),invalidCursor=()=>new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'分页位置无效。'}),encode=(v:string)=>Buffer.from(v).toString('base64url'),keyOf=(root:string)=>createHmac('sha256',root).update('home-health/query-cursor/v1').digest(),sign=(v:string,key:Buffer)=>createHmac('sha256',key).update(v).digest('base64url'),equal=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const active=['queued','preparing_inputs','assembling_context','calling_model','executing_tools','validating_actions','executing_actions','composing_response','failed_retryable','completed_needs_confirmation'] as const;
function cursorFor(payload:CursorPayload,key:Buffer){const body=encode(JSON.stringify(parseOrThrow(QueryCursorPayloadSchema,payload)));return`${body}.${sign(body,key)}`;}
function parseCursor(value:string,identity:QueryIdentity,conversationId:string,key:Buffer):CursorPayload{if(value.length>2048)throw invalidCursor();const[body,signature,extra]=value.split('.');if(!body||!signature||extra||!equal(signature,sign(body,key)))throw invalidCursor();try{const parsed=parseOrThrow(QueryCursorPayloadSchema,JSON.parse(Buffer.from(body,'base64url').toString()));if(parsed.householdId!==identity.householdId||parsed.memberId!==identity.memberId||parsed.conversationId!==conversationId)throw invalidCursor();return parsed;}catch{throw invalidCursor();}}
const messageKey=(status:string)=>({queued:'saved_waiting',preparing_inputs:'preparing_attachment',assembling_context:'searching_records',calling_model:'analyzing',executing_tools:'analyzing',validating_actions:'checking_records',executing_actions:'checking_records',composing_response:'composing_reply',completed:'composing_reply',completed_needs_confirmation:'waiting_confirmation',failed_retryable:'retryable_failure',failed_terminal:'terminal_failure',superseded:'superseded',cancelled:'superseded'}[status]??'analyzing');
const errorCode=(status:string)=>status==='failed_retryable'||status==='failed_terminal'?'TEMPORARILY_UNAVAILABLE':status==='cancelled'?'RUN_CANCELLED':status==='superseded'?'RUN_SUPERSEDED':undefined;
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const bounded=(value:unknown,max:number)=>typeof value==='string'&&value.trim().length>0&&value.trim().length<=max?value.trim():undefined;
const unitLabel=(value:unknown)=>({kg:'公斤',g:'克',cm:'厘米',mmHg:'毫米汞柱',bpm:'次/分',hours:'小时'}[String(value)]??bounded(value,32));
function proposalSummary(snapshot:Record<string,unknown>):string|undefined{
 const explicit=[snapshot.safeSummary,snapshot.summary,snapshot.prompt].map(value=>bounded(value,2000)).find(Boolean);if(explicit)return explicit;
 const proposal=object(snapshot.proposal),payload=object(proposal.payload),details=object(payload.details),action=bounded(proposal.action,100);
 if(action==='health_event.record'||action==='health_event.correct'){
  const kind=bounded(payload.eventKind,100);
  if(kind==='measurement'){
   const metric=bounded(details.metric,100)??bounded(details.name,100)??(details.unit==='kg'?'weight':undefined),label={weight:'体重',height:'身高',temperature:'体温',heart_rate:'心率',blood_pressure:'血压'}[metric??'']??'测量值',value=typeof details.value==='number'||typeof details.value==='string'?String(details.value):undefined,unit=unitLabel(details.unit);
   if(value)return`${label} ${value}${unit?` ${unit}`:''}`;
  }
  if(kind==='exercise')return `运动：${summarizeExercise(details as import('../../../contracts/src/common').JsonValue)}`.slice(0,2000);
  if(kind==='sleep'&&typeof details.durationHours==='number')return`睡眠 ${details.durationHours} 小时`;
  if(kind==='diet'){const food=bounded(details.food,500)??(Array.isArray(details.foods)?details.foods.map(item=>bounded(item,100)).filter(Boolean).join('、'):undefined);if(food)return`饮食：${food}`;}
  const text=bounded(details.text,1500);if(text)return text;
  return '一项健康记录';
 }
 if(action?.startsWith('memory.'))return bounded(payload.normalizedText,1800)??bounded(payload.text,1800)??'一项家庭记忆';
 if(action?.startsWith('reminder.'))return bounded(payload.title,1800)??bounded(payload.text,1800)??'一项提醒';
 return undefined;
}
function confirmationMemberIds(snapshot:Record<string,unknown>):string[]{const payload=object(object(snapshot.proposal).payload),refs=payload.relatedMemberRefs;return Array.isArray(refs)?refs.filter((value):value is string=>typeof value==='string'):[];}
async function confirmationView(executor:Executor,identity:QueryIdentity,row:{id:string;public_version:string;status:string;display_snapshot_json:unknown}){
 const snapshot=object(row.display_snapshot_json),summary=proposalSummary(snapshot)??'一项待确认记录',ids=confirmationMemberIds(snapshot);
 const members=ids.length?await executor.selectFrom('members').select('preferred_name').where('household_id','=',identity.householdId).where('id','in',ids).execute():[];
 const about=bounded(snapshot.about,200)??members.map(member=>member.preferred_name).filter(Boolean).join('、').slice(0,200)??'家庭成员';
 const proposal=object(snapshot.proposal),payload=object(proposal.payload),details=object(payload.details);
 const rule=proposal.action==='health_event.record'&&payload.eventKind==='measurement'?resolveMeasurementEditRule(details):undefined;
 const editFields=rule&&(typeof details.value==='number'||typeof details.value==='string')
  ?[{key:'value' as const,label:'数值',kind:'number' as const,value:String(details.value),minimum:rule.minimum,maximum:rule.maximum,step:rule.step,suffix:rule.unitLabel}]
  :[];
 return{id:row.id,entityVersion:row.public_version,status:row.status,summary,about:about||'家庭成员',editFields};
}
export function createQueryStore(db:Kysely<DatabaseSchema>,rootSecret:string,hooks:QueryStoreHooks={}){if(rootSecret.length<32)throw new Error('Query cursor root secret must contain at least 32 characters.');const key=keyOf(rootSecret);
 async function conversation(executor:Executor,identity:QueryIdentity){const row=await executor.selectFrom('conversations').selectAll().where('household_id','=',identity.householdId).where('owner_member_id','=',identity.memberId).executeTakeFirst();if(!row)throw notFound();await hooks.afterConversationRead?.();return row;}
 function runView(row:{id:string;trigger_message_id:string;status:string;processing_version:string;public_version:string}){const code=errorCode(row.status);return parseOrThrow(AgentRunViewSchema,{id:row.id,triggerMessageId:row.trigger_message_id,status:row.status,processingVersion:row.processing_version,userMessageKey:messageKey(row.status),...(code?{safeErrorCode:code}:{}),entityVersion:row.public_version});}
 async function interactionCards(executor:Executor,identity:QueryIdentity,runIds:readonly string[]){
  const result=new Map<string,unknown[]>();if(!runIds.length)return result;
  const progressRows=await executor.selectFrom('agent_runs').select(['id','progress_summary_json']).where('household_id','=',identity.householdId).where('id','in',[...runIds]).execute();
  const memoryRuns=new Map<string,string>(),confirmationRuns=new Map<string,string>();
  for(const row of progressRows){const progress=row.progress_summary_json&&typeof row.progress_summary_json==='object'&&!Array.isArray(row.progress_summary_json)?row.progress_summary_json as Record<string,unknown>:{};const objects=progress.objectBindings&&typeof progress.objectBindings==='object'&&!Array.isArray(progress.objectBindings)?progress.objectBindings as Record<string,unknown>:{};for(const value of Object.values(objects))if(typeof value==='string')memoryRuns.set(value,row.id);const confirmations=progress.confirmationBindings&&typeof progress.confirmationBindings==='object'&&!Array.isArray(progress.confirmationBindings)?progress.confirmationBindings as Record<string,unknown>:{};for(const value of Object.values(confirmations))if(typeof value==='string')confirmationRuns.set(value,row.id);}
  if(confirmationRuns.size){const rows=await executor.selectFrom('confirmation_requests').select(['id','public_version','status','display_snapshot_json']).where('household_id','=',identity.householdId).where('operator_member_id','=',identity.memberId).where('id','in',[...confirmationRuns.keys()]).execute();for(const row of rows){const runId=confirmationRuns.get(row.id)!;result.set(runId,[...(result.get(runId)??[]),{kind:'confirmation',confirmation:await confirmationView(executor,identity,row)}]);}}
  if(memoryRuns.size){const rows=await executor.selectFrom('memories as m').innerJoin('memory_versions as v',join=>join.onRef('v.id','=','m.current_version_id').onRef('v.household_id','=','m.household_id')).leftJoin('members as member',join=>join.onRef('member.id','=','m.primary_member_id').onRef('member.household_id','=','m.household_id')).select(['m.id','m.status','v.version_no','v.normalized_text','v.recorded_by_member_id','member.preferred_name']).where('m.household_id','=',identity.householdId).where('m.id','in',[...memoryRuns.keys()]).where(eb=>eb.or([eb('v.recorded_by_member_id','=',identity.memberId),eb('m.primary_member_id','=',identity.memberId)])).execute();for(const row of rows){const runId=memoryRuns.get(row.id)!,summary=row.normalized_text.trim().slice(0,2000)||'已保存的记忆';result.set(runId,[...(result.get(runId)??[]),{kind:'memory',memory:{id:row.id,entityVersion:String(row.version_no),status:row.status,summary,about:row.preferred_name?.slice(0,200)??'家庭成员'}}]);}}
  return result;
 }
 async function attachmentViews(executor:Executor,identity:QueryIdentity,conversationId:string,options:{messageIds?:readonly string[];currentState?:boolean}={}){let query=executor.selectFrom('attachments as a').innerJoin('attachment_blobs as b',j=>j.onRef('b.id','=','a.blob_id').onRef('b.household_id','=','a.household_id')).innerJoin('messages as m',j=>j.onRef('m.id','=','a.message_id').onRef('m.household_id','=','a.household_id')).select(['a.id','a.public_version','a.message_id','a.original_filename','a.created_at','b.detected_media_type','b.byte_size']).where('a.household_id','=',identity.householdId).where('m.conversation_id','=',conversationId);if(options.messageIds){if(!options.messageIds.length)return new Map<string,unknown[]>();query=query.where('a.message_id','in',[...options.messageIds]);}let rows;if(options.currentState)rows=await query.where(eb=>eb.or([eb.exists(eb.selectFrom('attachment_derivatives as d').select('d.id').whereRef('d.household_id','=','a.household_id').whereRef('d.attachment_id','=','a.id').where('d.status','in',['pending','running','failed'])),eb.exists(eb.selectFrom('agent_runs as r').select('r.id').whereRef('r.household_id','=','a.household_id').whereRef('r.trigger_message_id','=','m.id').where('r.status','in',[...active]))])).orderBy('a.created_at','desc').orderBy('a.id','desc').limit(128).execute();else rows=await query.orderBy('a.created_at').orderBy('a.id').execute();const ids=rows.map(r=>r.id),derivatives=ids.length?await executor.selectFrom('attachment_derivatives').select(['attachment_id','status','text_content','part_no']).where('household_id','=',identity.householdId).where('attachment_id','in',ids).execute():[],result=new Map<string,unknown[]>();for(const row of rows){const own=derivatives.filter(x=>x.attachment_id===row.id),statuses=own.map(x=>x.status),processingState=!statuses.length?'not_requested':statuses.some(x=>x==='running')?'processing':statuses.some(x=>x==='pending')?'queued':statuses.some(x=>x==='failed')?'failed':statuses.every(x=>x==='completed')?'completed':'superseded',fullText=own.filter(x=>x.status==='completed'&&x.text_content).sort((a,b)=>(a.part_no??0)-(b.part_no??0)).map(x=>x.text_content!).join(row.detected_media_type.startsWith('audio/')?' ':'\n'),extractedText=fullText.slice(0,16000),view={id:row.id,entityVersion:row.public_version,fileName:row.original_filename,mediaType:row.detected_media_type,sizeBytes:Number(row.byte_size),uploadState:'stored',processingState,...(extractedText?{extractedText,...(fullText.length>extractedText.length?{extractionTruncated:true}:{})}:{})},list=result.get(row.message_id!)??[];list.push(view);result.set(row.message_id!,list);}return result;}
 function visibleMessages(executor: Executor, identity: QueryIdentity, conversationId: string, includeFavorites: boolean) {
   return executor.selectFrom('messages').selectAll()
     .where('household_id', '=', identity.householdId)
     .where('conversation_id', '=', conversationId)
     .where(eb => eb.or([eb('role', '!=', 'assistant'), eb('assistant_status', '=', 'complete'), eb('assistant_visible', '=', true)]))
     .$if(includeFavorites, q => q.select(eb => eb.exists(
       eb.selectFrom('message_favorites as f').select('f.message_id')
         .where('f.household_id', '=', identity.householdId)
         .where('f.member_id', '=', identity.memberId)
         .where('f.conversation_id', '=', conversationId)
         .whereRef('f.message_id', '=', 'messages.id')
     ).as('favorite')));
 }

 type VisibleRow = Selectable<DatabaseSchema['messages']> & { favorite?: boolean | 0 | 1 };
 async function messageViews(executor: Executor, identity: QueryIdentity, conversationId: string, visible: VisibleRow[]) {
   const attachments = await attachmentViews(executor, identity, conversationId, { messageIds: visible.map(row => row.id) });
   const refs = new Set(visible.flatMap(row => row.reply_to_message_id ? [row.id, row.reply_to_message_id] : [row.id]));
   const runs = refs.size ? await executor.selectFrom('agent_runs').select(['id', 'trigger_message_id'])
     .where('household_id', '=', identity.householdId)
     .where('conversation_id', '=', conversationId)
     .where('trigger_message_id', 'in', [...refs]).execute() : [];
   const cards = await interactionCards(executor, identity, runs.map(run => run.id));
   return visible.map(row => {
     const run = runs.find(candidate => candidate.trigger_message_id === row.id || candidate.trigger_message_id === row.reply_to_message_id);
     return parseOrThrow(MessageViewSchema, {
       id: row.id, sequenceNo: row.sequence_no, role: row.role, createdAt: row.created_at.toISOString(),
       content: row.role === 'system_event'
         ? { kind: 'system_event', messageKey: row.assistant_status === 'superseded' ? 'reply_superseded' : 'processing_failed' }
         : row.original_text ? { kind: 'text', text: row.original_text } : { kind: 'attachments_only' },
       attachments: attachments.get(row.id) ?? [],
       deliveryState: 'saved',
       ...(row.role === 'assistant' ? { cards: run ? cards.get(run.id) ?? [] : [] } : {}),
       ...(row.role === 'assistant' && row.assistant_status ? { assistantState: row.assistant_status === 'draft' ? 'streaming' : row.assistant_status } : {}),
       ...(run ? { runId: run.id } : {}),
       ...(row.favorite !== undefined ? { favorite: Boolean(row.favorite) } : {}),
     });
   });
 }

 const snapshot=<T>(work:(tx:Transaction<DatabaseSchema>,now:Date)=>Promise<T>)=>db.transaction().setIsolationLevel('repeatable read').setAccessMode('read only').execute(tx=>work(tx,new Date()));
 return{
  current:(identity:QueryIdentity)=>snapshot(async(tx,now)=>{const row=await conversation(tx,identity);return parseOrThrow(CurrentConversationViewSchema,{id:row.id,latestSequenceNo:(BigInt(row.next_sequence)-1n).toString(),processingVersion:row.processing_version,eventWatermark:await publicMemberEventWatermark(tx,identity,now)});}),
  async messages(identity: QueryIdentity, options: MessageSearchRequest & {limit: number; includeFavorites?: boolean}) {
    if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100) throw invalidCursor();
    const current = await conversation(db,identity);
    const before = options.cursor ? parseCursor(options.cursor,identity,current.id,key).beforeSequence : current.next_sequence;
    let messages = visibleMessages(db, identity, current.id, !!options.includeFavorites)
      .where('sequence_no', '<', before);
    if (options.favoritesOnly) {
      const favorites = db.selectFrom('message_favorites').select('message_id')
        .where('household_id', '=', identity.householdId)
        .where('member_id', '=', identity.memberId)
        .where('conversation_id', '=', current.id);
      messages = messages.where('id', 'in', favorites).where('role', '=', 'assistant').where('assistant_status', '=', 'complete');
    }
    if (options.from && options.until) {
      messages = messages.where('created_at','>=',new Date(options.from)).where('created_at','<',new Date(options.until));
    }
    const term = options.query?.trim();
    if (term) {
      // Match literal text (including % and _). Only audio-only messages display a transcript.
      messages = messages.where('role','!=','system_event').where(eb => eb.or([
        sql<boolean>`strpos(lower(messages.original_text), lower(${term})) > 0`,
        sql<boolean>`coalesce(messages.original_text, '') = '' and exists (
          select 1 from attachments a
            join attachment_blobs b on b.household_id = a.household_id and b.id = a.blob_id
            join attachment_derivatives d on d.household_id = a.household_id and d.attachment_id = a.id
          where a.household_id = messages.household_id and a.message_id = messages.id
            and b.detected_media_type like 'audio/%'
            and d.derivative_type = 'transcription' and d.status = 'completed' and d.text_content <> ''
          group by a.id
          having strpos(lower(left(string_agg(d.text_content, ' ' order by d.part_no nulls first), 16000)), lower(${term})) > 0
        )`,
      ]));
    }
    const rows = await messages.orderBy('sequence_no','desc').limit(options.limit+1).execute();
    const visible = rows.slice(0,options.limit);
    const items = await messageViews(db, identity, current.id, options.favoritesOnly
      ? visible.map(row => ({...row, favorite: true})) : visible);
    const hasMore = rows.length > options.limit;
    const last = visible.at(-1);
    return parseOrThrow(MessagePageSchema, {
      items, hasMore,
      ...(hasMore && last ? { nextCursor: cursorFor({
        v: 1, householdId: identity.householdId, memberId: identity.memberId,
        conversationId: current.id, beforeSequence: last.sequence_no,
      }, key) } : {}),
    });
  },

  setFavorite: (identity: QueryIdentity, input: MessageFavorite) => db.transaction().execute(async tx => {
    const current = await conversation(tx, identity);
    // Serialize concurrent changes for this reply, even if the bookmark doesn't yet exist.
    const target = await tx.selectFrom('messages').select('id')
      .where('household_id', '=', identity.householdId).where('conversation_id', '=', current.id)
      .where('id', '=', input.messageId).where('sequence_no', '<', current.next_sequence)
      .where('role', '=', 'assistant').where('assistant_status', '=', 'complete')
      .forUpdate().executeTakeFirst();
    if (!target) throw notFound();
    const key = {
      household_id: identity.householdId, member_id: identity.memberId,
      conversation_id: current.id, message_id: target.id,
    };
    if (input.favorite) {
      await tx.insertInto('message_favorites').values(key).onConflict(oc => oc.doNothing()).execute();
    } else {
      await tx.deleteFrom('message_favorites').where(eb => eb.and(key)).execute();
    }
    return input;
  }),

  messageContext: (identity: QueryIdentity, input: MessageContextRequest) => snapshot(async tx => {
    const current = await conversation(tx, identity);
    const visible = visibleMessages(tx, identity, current.id, true).where('sequence_no', '<', current.next_sequence);
    const anchor = await visible.where('id', '=', input.messageId).executeTakeFirst();
    if (!anchor) throw notFound();
    // Look one row past each edge. Sequence numbers can have gaps where drafts are hidden.
    const limit = input.direction === 'around' ? 10 : 20;
    const older = input.direction === 'newer' ? [] : await visible.where('sequence_no', '<', anchor.sequence_no)
      .orderBy('sequence_no', 'desc').limit(limit + 1).execute();
    const newer = input.direction === 'older' ? [] : await visible.where('sequence_no', '>', anchor.sequence_no)
      .orderBy('sequence_no', 'asc').limit(limit + 1).execute();
    const rows = [
      ...older.slice(0, limit).reverse(),
      ...(input.direction === 'around' ? [anchor] : []),
      ...newer.slice(0, limit),
    ];
    return parseOrThrow(MessageContextSchema, {
      items: await messageViews(tx, identity, current.id, rows),
      hasOlder: input.direction === 'newer' || older.length > limit,
      hasNewer: input.direction === 'older' || newer.length > limit,
    });
  }),
  state:(identity:QueryIdentity)=>snapshot(async(tx,now)=>{const current=await conversation(tx,identity),runRows=await tx.selectFrom('agent_runs').select(['id','trigger_message_id','status','processing_version','public_version']).where('household_id','=',identity.householdId).where('conversation_id','=',current.id).where('status','in',[...active]).orderBy('created_at','desc').orderBy('id','desc').limit(32).execute(),attachmentMap=await attachmentViews(tx,identity,current.id,{currentState:true}),rows=await tx.selectFrom('confirmation_requests').select(['id','status','display_snapshot_json','public_version']).where('household_id','=',identity.householdId).where('conversation_id','=',current.id).where('operator_member_id','=',identity.memberId).where('status','=','pending').orderBy('created_at','desc').orderBy('id','desc').limit(128).execute(),confirmations=await Promise.all(rows.map(row=>confirmationView(tx,identity,row)));return parseOrThrow(CurrentConversationStateSchema,{conversation:{id:current.id,latestSequenceNo:(BigInt(current.next_sequence)-1n).toString(),processingVersion:current.processing_version,eventWatermark:await publicMemberEventWatermark(tx,identity,now)},activeRuns:runRows.map(runView),attachments:[...attachmentMap.values()].flat(),confirmations});}),
  async run(identity:QueryIdentity,runId:string){const current=await conversation(db,identity),row=await db.selectFrom('agent_runs').select(['id','trigger_message_id','status','processing_version','public_version']).where('household_id','=',identity.householdId).where('conversation_id','=',current.id).where('id','=',runId).executeTakeFirst();if(!row)throw notFound();return runView(row);}
 };}
export type QueryStore=ReturnType<typeof createQueryStore>;
