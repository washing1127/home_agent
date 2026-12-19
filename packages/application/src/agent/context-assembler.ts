import { personalAlias } from './personal-alias';
import { selectDietSkill } from './skills/diet';
import { selectFamilyUpdates, summarizeFamilyActivity, FAMILY_UPDATES_SKILL } from './skills/family-updates';
import { MODEL_TURN_PROTOCOL } from '../../../contracts/src/model-turn';
import type { JsonValue } from '../../../contracts/src/common';
import { json } from '../ports/context';
import { createActionRegistry } from '../actions/registry';
import type { AgentToolRegistry } from '../tools/registry';
import type { AgentRunStore, ModelTurnRequest, TrustedRunContext } from './types';
import type { RetrievalService } from '../retrieval/service';
import { RetrievalPlanner, resolveMemberScope } from '../retrieval/planner';

/** Phase 8 assembles persisted message data and pending confirmations; retrieval is a later phase. */
export class ContextAssembler {
  constructor(private readonly store: AgentRunStore, private readonly tools: AgentToolRegistry, private readonly retrieval?: RetrievalService, private readonly now: () => Date = () => new Date()) {}
  async assemble(run: TrustedRunContext): Promise<ModelTurnRequest> {
    await run.assertCurrent();
    const input = run.progress.inputSnapshot ?? await this.store.inputs(run);
    for (const [ref, id] of Object.entries({ ...input.previousRunBindings, ...run.progress.objectBindings })) run.targetRefs.set(ref, id);
    for (const [ref, id] of Object.entries(run.progress.confirmationBindings ?? {})) run.confirmationRefs.set(ref, id);
    for (const [ref,id] of Object.entries(run.progress.retrievalTargetBindings??{}))run.targetRefs.set(ref,id);
    for (const [ref,id] of Object.entries(run.progress.retrievalEvidenceBindings??{}))run.evidenceRefs.set(ref,id);
    for(const [ref,id] of Object.entries(run.progress.toolEvidenceBindings??{}))run.evidenceRefs.set(ref,id);
    const members = input.members.map((member, index) => { const memberRef = `member-${index + 1}`; run.memberRefs.set(memberRef, member.id); return { memberRef, label: member.label, ...(member.relationship ? { relationship: member.relationship } : {}), ...(member.aliases ? { aliases: member.aliases } : {}) }; });
    const messageRefs = new Map(input.messages.map((message,index)=>[message.id,`evidence-${index+1}`]));
    const messages = input.messages.map((message, index) => { const evidenceRef = `evidence-${index + 1}`; run.evidenceRefs.set(evidenceRef, message.sourceId);if(message.role==='user'){run.urlRefs??=new Map();for(const raw of message.text.match(/https?:\/\/[^\s<>"']+/g)??[]){let normalized:string;try{const url=new URL(raw);url.hash='';normalized=url.toString();}catch{continue;}if(![...run.urlRefs.values()].includes(normalized))run.urlRefs.set(`url-${run.urlRefs.size+1}`,normalized);}} return { ...(message.parentMessageId&&messageRefs.has(message.parentMessageId)?{parentMessageRef:messageRefs.get(message.parentMessageId)!}:{}), ...(message.createdAt?{createdAt:message.createdAt}:{}), role: message.role, text: message.text, evidenceRef, trust: 'untrusted_data' as const }; });
    const pendingConfirmations = input.confirmations.map((confirmation, index) => {
      const confirmationRef = `confirmation-${index + 1}`; run.confirmationRefs.set(confirmationRef, confirmation.id); run.confirmationActionTypes.set(confirmationRef, confirmation.action);
      return { confirmationRef, action: confirmation.action, status: 'not_effective' as const, payload: json(toTemporary(confirmation.payload, run)) };
    });
    const availableTools = this.tools.entries().map(tool => { run.allowedTools.add(`${tool.name}/v${tool.version}`); return { name: tool.name, version: tool.version, inputSchema: JSON.parse(JSON.stringify(tool.inputSchema)) as JsonValue }; });
    const availableActions = [...createActionRegistry(this.store.services(run)).values()].map(action => { run.allowedActions.add(action.name); return { name: action.name, version: action.version, payloadSchema: JSON.parse(JSON.stringify(action.payloadSchema)) as JsonValue }; });
    const triggerIndex = input.messages.findIndex(message => message.id === run.triggerMessageId);
    if (triggerIndex < 0) throw new Error('HARNESS_TRIGGER_MESSAGE_MISSING');
    const queryText=input.messages[triggerIndex]!.text;
    const priorTexts=input.messages.slice(0,triggerIndex).filter(message=>message.role==='user'&&!message.parentMessageId).map(message=>message.text);
    const names=input.members.flatMap(m=>[m.label,...(m.aliases??[])]);
    const selection=run.progress.harness?.profile.skills?.familyUpdates?.enabled===false?undefined:selectFamilyUpdates(queryText,priorTexts,names);
    if(selection)run.allowedActions.clear();
    let scope=resolveMemberScope({actorMemberId:run.actor.operatorMemberId,queryText,members:input.members});
    if(!scope.kinship&&selection&&/谁.{0,20}(?:聊|消息|联系)/u.test(queryText))scope={status:'resolved',targetMemberIds:input.members.map(member=>member.id),requestedTerms:['家庭成员活动']};
    let retrievalText=queryText;
    const personalFollowUp = /^(?:那)?(?:他|她)(?:的|呢|最近|今天|昨天|体重|吃|睡|还|有|又|也|身高|血压|怎么样)/u;
    const continuingPerson = scope.status !== 'resolved' && personalFollowUp.test(queryText);
    const continuesScope=selection?.reuseQuery||((scope.status==='unresolved'||selection?.inherited)&&/^(?:他|她|具体|详细|细说|展开|多少|哪天|什么时候|体重|饮食|睡眠|吃|训练)/u.test(queryText));
    if(!scope.kinship&&!continuingPerson&&selection&&continuesScope&&priorTexts.length){
      for(const priorText of [...priorTexts].reverse()){
        if(!selectFamilyUpdates(priorText,[],names))continue;
        const priorScope=resolveMemberScope({actorMemberId:run.actor.operatorMemberId,queryText:priorText,members:input.members});
        if(priorScope.status==='resolved'&&(!/^(?:他|她)(?!们)/u.test(queryText)||priorScope.targetMemberIds.length===1)){
          scope=priorScope;
          if(selection.reuseQuery)retrievalText=priorText;
        }
        break;
      }
    }
    // A short follow-up can only refer back along an uninterrupted chain of questions.
    if (!scope.kinship && continuingPerson) {
      for (const text of [...priorTexts].reverse()) {
        const prior = resolveMemberScope({actorMemberId:run.actor.operatorMemberId,queryText:text,members:input.members});
        if (prior.kinship || prior.status === 'resolved' && selectFamilyUpdates(text, [], names)) {
          scope = prior.targetMemberIds.length === 1 ? prior : {...prior,status:'ambiguous',targetMemberIds:[]};
          break;
        }
        if (!personalFollowUp.test(text)) break;
      }
    }
    const clarify=!!personalAlias(queryText) || scope.kinship && scope.status!=='resolved';
    if (clarify) {
      run.allowedActions.clear();
      run.allowedTools.clear();
    }
    const memberScope={...(scope.kinship ? {kinship:true as const} : {}),status:scope.status,targetMemberRefs:scope.targetMemberIds.flatMap(id=>{const ref=[...run.memberRefs].find(([,value])=>value===id)?.[0];return ref?[ref]:[];}),requestedTerms:scope.requestedTerms};
    if(run.progress.retrievalContext&&this.retrieval){const valid=await this.retrieval.revalidateSnapshot(run.householdId,run.progress.retrievalTargetBindings??{},run.progress.retrievalContext);if(valid.length!==run.progress.retrievalContext.length){run.progress.retrievalContext=valid;run.progress.retrievalCoverage={...(run.progress.retrievalCoverage??{truncated:false,truncationReasons:[],candidateCount:valid.length,expandedCount:valid.length,includedCount:valid.length}),truncated:true,truncationReasons:[...(run.progress.retrievalCoverage?.truncationReasons??[]),'stale_snapshot'],includedCount:valid.length};await this.store.saveProgress(run,run.progress);}}
    const retrievedContext = clarify || run.progress.retrievalContext ? undefined : this.retrieval ? await this.retrieval.retrieve({...new RetrievalPlanner().plan({householdId:run.householdId,actorMemberId:run.actor.operatorMemberId,queryText:retrievalText,members:input.members,now:this.now()}),targetMemberIds:scope.targetMemberIds}) : undefined;
    let retrievalEvidenceIndex = 0;
    const contextItems = retrievedContext?.items.map((item, itemIndex) => {
      const targetRef = `retrieval-object-${itemIndex + 1}`; run.targetRefs.set(targetRef, item.candidate.id);
      const evidenceRefs = item.evidenceSourceIds.map(sourceId => { const existing = [...run.evidenceRefs].find(([, id]) => id === sourceId)?.[0]; if (existing) return existing; const ref = `retrieval-evidence-${++retrievalEvidenceIndex}`; run.evidenceRefs.set(ref, sourceId); return ref; });
      const memberRefs=item.candidate.memberIds.map(id=>[...run.memberRefs].find(([,value])=>value===id)?.[0]).filter((ref):ref is string=>!!ref);
      const recordedByMemberRef=item.candidate.recordedByMemberId?[...run.memberRefs].find(([,value])=>value===item.candidate.recordedByMemberId)?.[0]:undefined;
      const mapDetail=(value:JsonValue):JsonValue=>{if(!value||typeof value!=='object'||Array.isArray(value))return value;const {memberId,...rest}=value as Record<string,JsonValue>;const memberRef=typeof memberId==='string'?[...run.memberRefs].find(([,id])=>id===memberId)?.[0]:undefined;return{...(memberRef?{memberRef}:{}),...rest};};
      const sourceEvidence=item.sourceEvidence?.map(value=>{const record=value as Record<string,JsonValue>,sourceId=record.sourceId,evidenceRef=typeof sourceId==='string'?[...run.evidenceRefs].find(([,id])=>id===sourceId)?.[0]:undefined;const rest={...record};delete rest.sourceId;return{...(evidenceRef?{evidenceRef}:{}),...rest};});
      return { kind: item.candidate.kind, status: item.candidate.confirmationStatus, text: item.text, memberRefs,...(recordedByMemberRef?{recordedByMemberRef}:{}),...(item.candidate.occurredAt?{occurredAt:item.candidate.occurredAt}:{}),...(item.candidate.timePrecision?{timePrecision:item.candidate.timePrecision}:{}),...(item.candidate.timezone?{timezone:item.candidate.timezone}:{}),...(item.candidate.originalTimeExpression?{originalTimeExpression:item.candidate.originalTimeExpression}:{}),...(item.candidate.category?{category:item.candidate.category}:{}),...(item.candidate.eventState?{eventState:item.candidate.eventState}:{}),householdEvent:item.candidate.householdEvent,currentVersion:item.candidate.currentVersion,...(item.structuredData!==undefined?{details:item.structuredData}:{}),...(item.memberDetails?{memberDetails:item.memberDetails.map(mapDetail)}:{}),...(sourceEvidence?{sourceEvidence}:{}), evidenceRefs, targetRef };
    });
    if(contextItems){run.progress.retrievalContext=contextItems;run.progress.retrievalTargetBindings=Object.fromEntries([...run.targetRefs].filter(([ref])=>ref.startsWith('retrieval-object-')));run.progress.retrievalEvidenceBindings=Object.fromEntries([...run.evidenceRefs].filter(([ref])=>ref.startsWith('retrieval-evidence-')));run.progress.retrievalCoverage={truncated:retrievedContext!.truncated,truncationReasons:[...retrievedContext!.truncationReasons],...retrievedContext!.coverage};}
    if (!run.progress.inputSnapshot) run.progress.inputSnapshot = structuredClone(input);
    if(!run.progress.retrievalContext||contextItems)await this.store.saveProgress(run,run.progress);
    const persistedContext=run.progress.retrievalContext;const coverage=run.progress.retrievalCoverage;
    const operatorMemberRef = [...run.memberRefs].find(([, id]) => id === run.actor.operatorMemberId)?.[0];
    if (!operatorMemberRef) throw new Error('HARNESS_OPERATOR_REFERENCE_MISSING');
    const messageCreatedAt=input.messages[triggerIndex]!.createdAt;
    let timeContext:ModelTurnRequest['timeContext'];
    if(messageCreatedAt&&Number.isFinite(Date.parse(messageCreatedAt))){
      try{const timezone=input.timezone??run.actor.timezone,parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(messageCreatedAt));
        const localDate=['year','month','day'].map(type=>parts.find(part=>part.type===type)!.value).join('-');
        timeContext={messageCreatedAt,timezone,localDate};
      }catch{/* Missing or invalid legacy time must never fall back to processing time. */}
    }
    const familyUpdates=selection?{...FAMILY_UPDATES_SKILL,mode:selection.mode,activity:timeContext?(input.familyActivity??[]).filter(row=>scope.targetMemberIds.includes(row.memberId)).flatMap(row=>{const memberRef=[...run.memberRefs].find(([,id])=>id===row.memberId)?.[0];return memberRef?[{memberRef,...summarizeFamilyActivity(row,timeContext.messageCreatedAt,timeContext.timezone)}]:[];}):[]}:undefined;
    const request:ModelTurnRequest = { ...(familyUpdates?{familyUpdates}:{}), memberScope,...(timeContext?{timeContext}:{}), protocol: MODEL_TURN_PROTOCOL, purpose: 'decide_next_step', identity: { operatorMemberRef }, currentMessageRef: messages[triggerIndex]!.evidenceRef, attachmentMessageRefs: messages.filter((_message,index)=>input.messages[index]!.parentMessageId===run.triggerMessageId||(!input.messages[index]!.parentMessageId&&index>triggerIndex)).map(message => message.evidenceRef), messages, members, pendingConfirmations, availableTools:clarify?[]:availableTools, availableActions:selection||clarify?[]:availableActions, priorReceipts: structuredClone(run.receipts), previousRunReceipts: input.previousRunReceipts ?? [], toolResults: structuredClone(run.progress.toolResults??[]), ...(persistedContext ? { retrievedContext: structuredClone(persistedContext) } : {}),...(coverage?{retrievalCoverage:structuredClone(coverage)}:{}) };
    const dietSkill=selectDietSkill(request,run.progress.harness?.profile.skills?.diet?.enabled!==false);
    if(dietSkill)request.dietSkill=dietSkill;
    return request;
  }
}
function toTemporary(value: unknown, run: TrustedRunContext): unknown {
  if (Array.isArray(value)) return value.map(item => toTemporary(item, run));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => {
    if (key === 'content' || key === 'details') return [key, child];
    const map = ['memberRef', 'relatedMemberRefs', 'applicableMemberRefs', 'recipientMemberRef'].includes(key) ? run.memberRefs
      : ['sourceRefs', 'explicitSharingEvidenceRef'].includes(key) ? run.evidenceRefs
      : ['targetRef', 'relatedEventRef'].includes(key) ? run.targetRefs : undefined;
    if (!map) return [key, toTemporary(child, run)];
    const convert = (id: unknown) => { const existing = [...map].find(([, known]) => known === id)?.[0]; if (existing) return existing; const ref = `context-${map === run.targetRefs ? 'object' : map === run.evidenceRefs ? 'evidence' : 'member'}-${map.size + 1}`; map.set(ref, String(id)); return ref; };
    return [key, Array.isArray(child) ? child.map(convert) : convert(child)];
  }));
}
