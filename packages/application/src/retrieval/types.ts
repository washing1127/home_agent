import type { JsonValue } from '@home-health/contracts';

export type RetrievalPartition = 'effective' | 'pending_confirmation';

export type RetrievalIntent = Readonly<{
  householdId: string;
  targetMemberIds: readonly string[];
  from?: string;
  to?: string;
  categories?: readonly string[];
  keywordCategories?: readonly string[];
  includeHouseholdEvents?: boolean;
  queryText: string;
  partitions: readonly RetrievalPartition[];
}>;

export type RetrievalCandidate = Readonly<{
  id: string;
  householdId: string;
  kind: 'health_event' | 'memory' | 'family_knowledge' | 'summary' | 'examination_item';
  memberIds: readonly string[];
  recordedByMemberId?: string;
  occurredAt?: string;
  timePrecision?: string; timezone?: string; originalTimeExpression?: string;
  category?: string;
  eventState?: 'planned' | 'ongoing' | 'occurred' | 'cancelled';
  confirmationStatus: RetrievalPartition;
  householdEvent: boolean;
  normalizedText: string;
  priority: number;
  currentVersion: number;
  effectiveFrom?:string;
  effectiveUntil?:string;
  status?: 'active' | 'withdrawn' | 'superseded' | 'expired';
}>;

export type RetrievalDetail = Readonly<{
  candidate: RetrievalCandidate;
  text: string;
  evidenceSourceIds: readonly string[];
  structuredData?: JsonValue;
  memberDetails?:readonly JsonValue[];
  sourceEvidence?:readonly JsonValue[];
}>;

export type RetrievalCandidatePage=Readonly<{items:readonly RetrievalCandidate[];hasMore:boolean}>;
export type RetrievalDetailPage=Readonly<{items:readonly RetrievalDetail[];hasMore:boolean;truncationReasons?:readonly string[]}>;

export interface RetrievalRepository {
  search(intent: RetrievalIntent, limit: number): Promise<RetrievalCandidatePage>;
  expand(householdId: string, candidateIds: readonly string[], limit: number): Promise<RetrievalDetailPage>;
}

export type RetrievalBudget = Readonly<{ maxCandidates: number; maxDetails: number; maxBytes: number; maxTokens: number }>;
export type RetrievalCoverage = Readonly<{ candidateCount:number; expandedCount:number; includedCount:number }>;
export type BudgetedRetrieval = Readonly<{ items: readonly RetrievalDetail[]; usedBytes: number; usedTokens: number; truncated: boolean; truncationReasons:readonly string[]; coverage:RetrievalCoverage }>;
export type RetrievedContextItem = Readonly<{ kind: RetrievalCandidate['kind']; status: RetrievalPartition; text: string; memberRefs:string[]; recordedByMemberRef?:string; occurredAt?:string; timePrecision?:string; timezone?:string; originalTimeExpression?:string; category?:string; eventState?:'planned'|'ongoing'|'occurred'|'cancelled'; householdEvent:boolean; currentVersion:number; details?:JsonValue; memberDetails?:readonly JsonValue[]; sourceEvidence?:readonly JsonValue[]; evidenceRefs: string[]; targetRef: string }>;
