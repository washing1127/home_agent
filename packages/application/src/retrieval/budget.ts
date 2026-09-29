import type { BudgetedRetrieval, RetrievalBudget, RetrievalDetail } from './types';

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
const boundJson=(value:unknown):{value:unknown;trimmed:boolean}=>{
  if(value===null||typeof value==='boolean'||typeof value==='number')return{value,trimmed:false};
  if(typeof value==='string')return value.length>4_000?{value:value.slice(0,4_000),trimmed:true}:{value,trimmed:false};
  if(Array.isArray(value)){let trimmed=value.length>64;const bounded=value.slice(0,64).map(boundJson);if(bounded.some(item=>item.trimmed))trimmed=true;return{value:bounded.map(item=>item.value),trimmed};}
  if(typeof value==='object'){const entries=Object.entries(value as Record<string,unknown>).filter(([key])=>key.length<=128).sort(([a],[b])=>a.localeCompare(b));let trimmed=entries.length!==Object.keys(value as object).length||entries.length>64;const bounded=entries.slice(0,64).map(([key,item])=>[key,boundJson(item)] as const);if(bounded.some(([,item])=>item.trimmed))trimmed=true;return{value:Object.fromEntries(bounded.map(([key,item])=>[key,item.value])),trimmed};}
  return{value:null,trimmed:true};
};

export class ContextBudgetStrategy {
  readonly limits: RetrievalBudget;
  constructor(limits: RetrievalBudget) {
    for (const value of Object.values(limits)) if (!Number.isSafeInteger(value) || value < 1) throw new Error('Retrieval budgets must be positive integers');
    this.limits = Object.freeze({ ...limits });
  }
  allocate(details: readonly RetrievalDetail[], input:{candidateCount?:number}={}): BudgetedRetrieval {
    const ranked = details.map((detail,index)=>({detail,index})).sort((a,b)=>b.detail.candidate.priority-a.detail.candidate.priority || Number(b.detail.candidate.confirmationStatus==='effective')-Number(a.detail.candidate.confirmationStatus==='effective') || a.index-b.index).map(value=>value.detail);
    const items: RetrievalDetail[] = []; let usedBytes = bytes('{"retrievedContext":[]}') + 128; let usedTokens = 128,evidenceCount=0,contentTrimmed=false;
    const eligible=ranked.slice(0,this.limits.maxDetails);
    for (const [rankIndex,raw] of eligible.entries()) {
      if (items.length >= this.limits.maxDetails) break;
      const futureItems=Math.min(eligible.length-rankIndex-1,Math.max(0,128-evidenceCount-1)),remaining=Math.max(0,128-evidenceCount-futureItems);if(remaining<1)break;
      const evidenceSourceIds=raw.evidenceSourceIds.slice(0,remaining);if(!evidenceSourceIds.length)continue;
      const evidenceBySource=new Map(raw.sourceEvidence?.flatMap(value=>{const sourceId=value&&typeof value==='object'&&!Array.isArray(value)?(value as Record<string,unknown>).sourceId:undefined;return typeof sourceId==='string'?[[sourceId,value] as const]:[]})??[]),sourceEvidenceRaw=raw.sourceEvidence?evidenceSourceIds.flatMap(sourceId=>{const value=evidenceBySource.get(sourceId);return value===undefined?[]:[value];}):undefined,memberDetailsRaw=raw.memberDetails?.slice(0,64);
      const structured=raw.structuredData===undefined?undefined:boundJson(raw.structuredData),memberDetails=memberDetailsRaw?.map(boundJson),sourceEvidence=sourceEvidenceRaw?.map(boundJson);
      if(evidenceSourceIds.length<raw.evidenceSourceIds.length||(raw.sourceEvidence?.length??0)>(sourceEvidence?.length??0)||(raw.memberDetails?.length??0)>(memberDetails?.length??0)||structured?.trimmed||memberDetails?.some(item=>item.trimmed)||sourceEvidence?.some(item=>item.trimmed))contentTrimmed=true;
      const detail={...raw,evidenceSourceIds,...(structured?{structuredData:structured.value as never}:{}),...(sourceEvidence?{sourceEvidence:sourceEvidence.map(item=>item.value) as never}:{}),...(memberDetails?{memberDetails:memberDetails.map(item=>item.value) as never}:{})};
      const serialized=JSON.stringify({kind:detail.candidate.kind,status:detail.candidate.confirmationStatus,text:detail.text,memberRefs:detail.candidate.memberIds,recordedByMemberRef:detail.candidate.recordedByMemberId,occurredAt:detail.candidate.occurredAt,category:detail.candidate.category,eventState:detail.candidate.eventState,householdEvent:detail.candidate.householdEvent,currentVersion:detail.candidate.currentVersion,details:detail.structuredData,memberDetails:detail.memberDetails,sourceEvidence:detail.sourceEvidence,evidenceRefs:detail.evidenceSourceIds,targetRef:detail.candidate.id});
      const detailBytes = bytes(serialized), detailTokens = Array.from(serialized).length;
      if (usedBytes + detailBytes > this.limits.maxBytes || usedTokens + detailTokens > this.limits.maxTokens) continue;
      items.push(detail); evidenceCount+=evidenceSourceIds.length;usedBytes += detailBytes; usedTokens += detailTokens;
    }
    const candidateCount=input.candidateCount??details.length,reasons:string[]=[];if(candidateCount>this.limits.maxCandidates)reasons.push('candidate_limit');if(details.length>this.limits.maxDetails)reasons.push('detail_limit');if(items.length<Math.min(details.length,this.limits.maxDetails))reasons.push('byte_or_token_limit');if(contentTrimmed)reasons.push('content_limit');
    return { items, usedBytes, usedTokens, truncated: reasons.length>0, truncationReasons:reasons, coverage:{candidateCount,expandedCount:details.length,includedCount:items.length} };
  }
}
