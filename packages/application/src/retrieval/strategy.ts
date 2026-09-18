import type { RetrievalCandidate, RetrievalIntent } from './types';

const intersects = (left: readonly string[], right: readonly string[]) => left.some(value => right.includes(value));

export class DefaultRetrievalStrategy {
  rank(intent: RetrievalIntent, candidates: readonly RetrievalCandidate[]): RetrievalCandidate[] {
    const filtered = candidates.filter(candidate => {
      if (candidate.householdId !== intent.householdId) return false;
      if (candidate.status && candidate.status !== 'active') return false;
      if (!intent.partitions.includes(candidate.confirmationStatus)) return false;
      if (!(['family_knowledge','summary'].includes(candidate.kind) && candidate.memberIds.length === 0) && !intersects(candidate.memberIds, intent.targetMemberIds)) return false;
      if (!intent.includeHouseholdEvents && candidate.householdEvent) return false;
      if (candidate.kind==='health_event'&&intent.categories?.length && (!candidate.category || !intent.categories.includes(candidate.category))) return false;
      const now=new Date().toISOString();if(candidate.effectiveFrom&&candidate.effectiveFrom>now)return false;if(candidate.effectiveUntil&&candidate.effectiveUntil<=now)return false;
      if (intent.from && candidate.occurredAt && candidate.occurredAt < intent.from) return false;
      if (intent.to && candidate.occurredAt && candidate.occurredAt > intent.to) return false;
      return true;
    });
    return filtered.sort((a, b) => b.priority - a.priority || b.confirmationStatus.localeCompare(a.confirmationStatus) || b.id.localeCompare(a.id));
  }
}
