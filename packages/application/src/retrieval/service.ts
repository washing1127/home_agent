import { ContextBudgetStrategy } from './budget';
import { DefaultRetrievalStrategy } from './strategy';
import type { BudgetedRetrieval, RetrievalIntent, RetrievalRepository } from './types';

export class RetrievalService {
  constructor(private readonly repository: RetrievalRepository, private readonly strategy: DefaultRetrievalStrategy, private readonly budget: ContextBudgetStrategy) {}
  async retrieve(intent: RetrievalIntent): Promise<BudgetedRetrieval> {
    const page = await this.repository.search(intent, this.budget.limits.maxCandidates),candidates=page.items;
    const ranked = this.strategy.rank(intent, candidates).slice(0, this.budget.limits.maxCandidates);
    if (!ranked.length) return { items: [], usedBytes: 0, usedTokens: 0, truncated: page.hasMore||candidates.length > 0, truncationReasons:page.hasMore?['candidate_limit']:candidates.length?['filtered']:[],coverage:{candidateCount:candidates.length+(page.hasMore?1:0),expandedCount:0,includedCount:0} };
    const expanded = await this.repository.expand(intent.householdId, ranked.map(item => item.id), this.budget.limits.maxDetails),details=expanded.items;
    const byId = new Map(ranked.map(item => [item.id, item]));
    const safe = this.strategy.rank(intent,details.map(detail=>detail.candidate)).map(current=>{const detail=details.find(value=>value.candidate.id===current.id)!;const original=byId.get(current.id)!;return {...detail,candidate:{...current,priority:original.priority}};}).filter(detail => detail.evidenceSourceIds.length > 0 && detail.candidate.currentVersion===byId.get(detail.candidate.id)?.currentVersion);
    const result=this.budget.allocate(safe,{candidateCount:candidates.length+(page.hasMore?1:0)}),reasons=[...result.truncationReasons];if(expanded.hasMore&&!reasons.includes('detail_limit'))reasons.push('detail_limit');for(const reason of expanded.truncationReasons??[])if(!reasons.includes(reason))reasons.push(reason);return {...result,truncated:result.truncated||page.hasMore||expanded.hasMore||reasons.length>0,truncationReasons:reasons,coverage:{...result.coverage,expandedCount:details.length}};
  }
  async revalidateSnapshot(householdId:string,bindings:Readonly<Record<string,string>>,context:readonly import('./types').RetrievedContextItem[]){const entries=Object.entries(bindings);if(!entries.length)return[];const page=await this.repository.expand(householdId,entries.map(([,id])=>id),entries.length),byId=new Map(page.items.map(item=>[item.candidate.id,item.candidate]));return context.filter(item=>{const id=bindings[item.targetRef],current=id?byId.get(id):undefined;if(!current||current.currentVersion!==item.currentVersion||current.confirmationStatus!==item.status||current.status!=='active')return false;const now=new Date().toISOString();return!(current.effectiveFrom&&current.effectiveFrom>now)&&!(current.effectiveUntil&&current.effectiveUntil<=now);});}
}
