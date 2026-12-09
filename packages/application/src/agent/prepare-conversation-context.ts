import { parseOrThrow } from '../../../contracts/src/common';
import { ConversationSummarySchema, type ConversationSummarizer } from './conversation-summary';
import { assembleHarnessTurn } from './prompt-assembler';
import type { AgentRunStore, ModelTurnRequest, TrustedRunContext } from './types';

/** Summary is a run checkpoint, never a health event or a replacement for raw messages. */
export async function prepareConversationContext(run:TrustedRunContext,request:ModelTurnRequest,store:AgentRunStore,summarizer?:ConversationSummarizer):Promise<ModelTurnRequest>{
  const profile=run.progress.harness?.profile,input=run.progress.inputSnapshot;
  if(!profile?.context.sections.some(section=>section.name==='conversationSummary')||!input)return request;
  const prior=input.previousConversationSummary;
  const summaryBudget=profile.context.sections.find(section=>section.name==='conversationSummary')!.maxTokens;
  if(!run.progress.conversationSummaryStatus){
    // Reserve room for a full summary before selecting the recent window. Later generation
    // cannot evict extra messages that were not included in the summary input.
    const preview=assembleHarnessTurn(profile,'decision',{...request,conversationSummary:{text:'s'.repeat(Math.max(0,Math.min(6000,summaryBudget-100))),incomplete:true},conversationCoverage:{summaryStatus:'unavailable',incomplete:true}});
    const body=JSON.parse(preview.messages[1].content) as {sections:{name:string;data:unknown}[]};
    const recent=body.sections.find(section=>section.name==='recentMessages')?.data as ModelTurnRequest['messages']|undefined;
    const retained=new Set(recent?.map(message=>message.evidenceRef)??[]);
    const omittedRefs=new Set(request.messages.filter(message=>message.evidenceRef!==request.currentMessageRef&&!request.attachmentMessageRefs?.includes(message.evidenceRef)&&!retained.has(message.evidenceRef)).map(message=>message.evidenceRef));
    const omitted=input.messages.filter((message,index)=>!message.parentMessageId&&omittedRefs.has(request.messages[index]!.evidenceRef)).map(({id,role,text,createdAt})=>{
      // Summary anchors must remain real message IDs; attachment evidence belongs to its parent.
      const attachmentEvidence=input.messages.flatMap((child,index)=>child.parentMessageId===id&&omittedRefs.has(request.messages[index]!.evidenceRef)?[{evidenceRef:request.messages[index]!.evidenceRef,text:child.text,...(child.createdAt?{createdAt:child.createdAt}:{})}]:[]);
      return {id,role,text:attachmentEvidence.length?JSON.stringify({originalText:text,attachmentEvidence}):text,...(createdAt?{createdAt}:{})};
    });
    let summary=prior,status:'generated'|'reused'|'unavailable'|'empty'=prior?'reused':'empty';
    if(omitted.length){
      if(summarizer){
        const result=await summarizer.summarize({householdId:run.householdId,conversationId:run.conversationId,timezone:input.timezone??run.actor.timezone,messages:omitted,...(prior?{previousSummary:prior}:{}),incomplete:input.historyIncomplete===true},{runId:run.runId,signal:run.signal,deadlineAt:run.deadlineAt});
        await run.assertCurrent();
        status=result.status;
        if('summary' in result){
          const candidate=parseOrThrow(ConversationSummarySchema,result.summary);
          const slot={text:candidate.text,incomplete:candidate.incomplete};
          const preview=assembleHarnessTurn(profile,'decision',{...request,conversationSummary:slot,conversationCoverage:{summaryStatus:status,incomplete:input.historyIncomplete===true||candidate.incomplete}});
          if(Buffer.byteLength(candidate.text)<=6000&&preview.report.find(section=>section.name==='conversationSummary')?.retainedCount===1)summary=candidate;
          else status='unavailable';
        }
      }else status='unavailable';
    }
    if(summary)run.progress.conversationSummary=summary;
    run.progress.conversationSummaryStatus=status;
    await store.saveProgress(run,run.progress);
  }
  const summary=run.progress.conversationSummary;
  return {...request,...(summary?{conversationSummary:{text:summary.text,incomplete:summary.incomplete}}:{}),conversationCoverage:{summaryStatus:run.progress.conversationSummaryStatus??'empty',incomplete:input.historyIncomplete===true||summary?.incomplete===true||run.progress.conversationSummaryStatus==='unavailable'}};
}
