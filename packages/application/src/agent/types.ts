import type { NutritionSummary } from '../nutrition/summary';
import type { ConversationSummary } from './conversation-summary';
import type { FamilyActivityRow, summarizeFamilyActivity } from './skills/family-updates';
import type {NutritionEstimate} from '../../../contracts/src/nutrition';
import type {DailyDietContext} from '../health-insights/daily-diet-context';
import type { ActorContext } from '../../../domain/src';
import type { ActionProposal, ActionType, ExecutionReceipt } from '../../../contracts/src/actions';
import type { JsonValue } from '../../../contracts/src/common';
import type { ModelTurnOutput, ModelTurnReferences } from '../../../contracts/src/model-turn';
import type { ToolExecutionResult, ToolRequest } from '../../../contracts/src/tools';
import type { ServiceDependencies, BusinessCommand } from '../ports/context';
import type { RetrievedContextItem } from '../retrieval/types';
import type { HarnessSnapshot } from './harness-profile';
import type { HarnessSectionReport } from './prompt-assembler';

export const RUN_STATES = ['queued', 'preparing_inputs', 'assembling_context', 'calling_model', 'executing_tools', 'validating_actions', 'executing_actions', 'composing_response', 'completed', 'completed_needs_confirmation', 'superseded', 'cancelled', 'failed_retryable', 'failed_terminal'] as const;
export type RunStatus = typeof RUN_STATES[number];
export type FinalResponse = Extract<ModelTurnOutput, { kind: 'final_response' }>;
export type TaskLease = { taskRecordId: string; workerId: string; version: number };
export type RunIdentity = { lease?: TaskLease; actionExecutionId?: string; householdId: string; runId: string; conversationId: string; processingVersion: string };
export type RunSnapshot = RunIdentity & { replyPublished?: boolean; status: RunStatus; actor: ActorContext; triggerMessageId: string; progress: RunProgress };
export type ReferenceEntry = { id: string; label: string; relationship?: string; aliases?: string[] };
export type InputSnapshot = {
  previousConversationSummary?: ConversationSummary;
  historyIncomplete?: boolean;
  familyActivity?: FamilyActivityRow[];
  timezone?: string;
  previousRunReceipts?: ExecutionReceipt[];
  previousRunBindings?: Record<string, string>;
  messages: { parentMessageId?: string; createdAt?: string; id: string; sourceId: string; text: string; role: 'user' | 'assistant' }[];
  members: ReferenceEntry[];
  confirmations: { id: string; action: ActionType; payload: JsonValue }[];
};
type RecordingReview = 'measurements' | 'meal' | 'exercise' | 'mealDetails' | 'mealDate';
export type RunProgress = { recordingReview?:RecordingReview; dietRepairAttempts?:number; dietRepairReason?: 'DIET_STATUS_REQUIRED' | 'DIET_RECEIPT_REQUIRED'; nutritionModelEstimates?:NutritionEstimate[]; toolResults?: ToolExecutionResult[]; conversationSummary?: ConversationSummary; conversationSummaryStatus?: 'generated'|'reused'|'unavailable'|'empty'; nutritionContext?:DailyDietContext; providerNutritionEstimates?:NutritionEstimate[]; harness?: HarnessSnapshot; harnessModelTurns?: number; harnessToolRequests?: number; modelCallId?: string; toolAttempts?: number; inputSnapshot?: InputSnapshot; objectBindings?: Record<string, string>; confirmationBindings?: Record<string, string>; toolEvidenceBindings?:Record<string,string>; retrievalContext?: RetrievedContextItem[]; retrievalTargetBindings?:Record<string,string>; retrievalEvidenceBindings?:Record<string,string>; retrievalCoverage?:{truncated:boolean;truncationReasons:string[];candidateCount:number;expandedCount:number;includedCount:number}; finalResponse?: FinalResponse; attemptErrors?: { code: string; at: string }[]; receipts: ExecutionReceipt[]; proposals?: ActionProposal[]; fallback_template_used?: boolean; fallback_template_version?: number; final_model_error?: string };
export type TrustedRunContext = RunSnapshot & {
  harnessCoverage?: HarnessSectionReport[];
  signal: AbortSignal;
  deadlineAt: Date;
  memberRefs: Map<string, string>;
  evidenceRefs: Map<string, string>;
  urlRefs?: Map<string,string>;
  targetRefs: Map<string, string>;
  confirmationRefs: Map<string, string>;
  confirmationActionTypes: Map<string, ActionType>;
  receipts: ExecutionReceipt[];
  allowedTools: Set<string>;
  allowedActions: Set<ActionType>;
  assertCurrent(): Promise<void>;
};
export type DietNutritionArchive = {providerEstimates:NutritionEstimate[];modelEstimates:NutritionEstimate[]};
export type ScaleReading = {status:'unavailable'} |
  {status:'effective'; subjectId:string; name:string; kg:number; measuredAt:string};
export interface AgentRunStore {
  previousScaleReading?(run:RunSnapshot):Promise<ScaleReading | undefined>;
  changePersonalAlias?(run: RunIdentity): Promise<import('./personal-alias').AliasResult>;
  loadDietNutrition?(run:TrustedRunContext,context:DailyDietContext):Promise<DietNutritionArchive>;
  saveDietNutrition?(run:TrustedRunContext,context:DailyDietContext,values:DietNutritionArchive):Promise<DietNutritionArchive>;
  dietDay?(run: TrustedRunContext, memberRef: string, date: string): Promise<import('../health-insights/daily-diet-context').DietDay>;
  dailyDietContext?(run:TrustedRunContext,currentEventIds:readonly string[]):Promise<DailyDietContext>;
  recordModelOutput?(run: TrustedRunContext, output: unknown, turn: number): Promise<void>;
  rejectActions?(run: RunIdentity, code: string): Promise<void>;
  actionStarted?(run: TrustedRunContext, command: BusinessCommand): Promise<string>;
  actionFinished?(run: RunIdentity, id: string, receipt: ExecutionReceipt): Promise<void>;
  toolStarted?(run: TrustedRunContext, request: ToolRequest, reused: boolean): Promise<string>;
  toolFinished?(run: TrustedRunContext, id: string, result: ToolExecutionResult, reused: boolean): Promise<void>;
  recordToolCall?(run: RunIdentity, request: ToolRequest, result: ToolExecutionResult): Promise<void>;
  load(householdId: string, runId: string): Promise<RunSnapshot>;
  assertCurrent(run: RunIdentity): Promise<void>;
  transition(run: RunIdentity, next: RunStatus, reason: string): Promise<RunStatus>;
  inputs(run: RunSnapshot): Promise<InputSnapshot>;
  saveProgress(run: RunIdentity, progress: RunProgress): Promise<void>;
  publishValidatedReply(run: RunIdentity, response: FinalResponse): Promise<{ streamId: string; messageId: string }>;
  saveResponse(run: RunIdentity, response: FinalResponse, progress: RunProgress, status: 'completed' | 'completed_needs_confirmation'): Promise<string>;
  services(run: RunIdentity): ServiceDependencies;
}
export type ModelTurnRequest = {
  dietEdit?: { action: 'health_event.correct' | 'health_event.retract'; targetRef: string; expectedVersion: number; memberRef: string; date: string; details: JsonValue };
  previousScaleReading?: {status:'unavailable'} | {status:'effective'; memberRef:string; kg:number; measuredAt:string};
  formatRetry?: 'blank' | 'json' | 'schema';
  dietSkill?: {id:'diet';version:1;reason:string};
  dietRetryReason?: 'DIET_STATUS_REQUIRED' | 'DIET_RECEIPT_REQUIRED';
  conversationSummary?: {text:string;incomplete:boolean};
  conversationCoverage?: {summaryStatus:string;incomplete:boolean};
  familyUpdates?: {id: 'family-updates'; version:1; mode:'overview'|'detail'; activity:(ReturnType<typeof summarizeFamilyActivity>&{memberRef:string})[]};
  timeContext?: { messageCreatedAt: string; timezone: string; localDate: string };
  nutritionContext?:DailyDietContext; providerNutritionEstimates?:NutritionEstimate[];
  nutritionSummary?:NutritionSummary; nutritionStage?:'estimate'|'final';
  currentMessageRef?: string;
  attachmentMessageRefs?: string[];
  identity?: { operatorMemberRef: string };
  memberScope?: { kinship?: true; status: 'resolved' | 'ambiguous' | 'unresolved'; targetMemberRefs: string[]; requestedTerms: string[] };
  protocol: 'home-health-agent/model-turn/v1';
  purpose: 'decide_next_step' | 'compose_final_response';
  messages: { parentMessageRef?: string; createdAt?: string; role: 'user' | 'assistant'; text: string; evidenceRef: string; trust: 'untrusted_data' }[];
  members: (Omit<ReferenceEntry, 'id'> & { memberRef: string })[];
  pendingConfirmations: { confirmationRef: string; action: ActionType; status: 'not_effective'; payload: JsonValue }[];
  availableTools: { name: string; version: number; inputSchema: JsonValue }[];
  availableActions: { name: ActionType; version: 1; payloadSchema: JsonValue }[];
  savedNutritionModelEstimates?:NutritionEstimate[];
  priorReceipts: ExecutionReceipt[];
  previousRunReceipts?: ExecutionReceipt[];
  remainingToolCalls?: number;
  recordingReview?: RecordingReview;
  toolResults: ToolExecutionResult[];
  retrievedContext?: RetrievedContextItem[];
  retrievalCoverage?: { truncated:boolean; truncationReasons:string[]; candidateCount:number; expandedCount:number; includedCount:number };
};
export interface ModelEngine { invoke(run: TrustedRunContext, request: ModelTurnRequest, turn: number, stream?: ReplyStream, auditRawOutput?: (value: unknown) => Promise<void>): Promise<ModelTurnOutput> }
export interface ReplyStream { chunk(text: string): Promise<void>; invalidate(): Promise<void> }
export function references(run: TrustedRunContext): ModelTurnReferences {
  return { memberRefs: new Set(run.memberRefs.keys()), evidenceRefs: new Set(run.evidenceRefs.keys()), targetRefs: new Set(run.targetRefs.keys()), receiptRefs: new Set(run.receipts.map(receipt => receipt.receiptRef)), previousReceiptRefs: new Set(run.progress.inputSnapshot?.previousRunReceipts?.map(receipt => receipt.receiptRef) ?? []), confirmationRefs: new Set(run.confirmationRefs.keys()), confirmationActionTypes: run.confirmationActionTypes };
}
