import { dietReview, matchesDietEdit, renderDietLedger, selectDietEdit } from '../nutrition/ledger';
import { combineFoodEstimates, splitFoodContext } from '../nutrition/food-parts';
import type { DietDay } from '../health-insights/daily-diet-context';
import { personalAlias, aliasReply } from './personal-alias';
import { familyScopeConflict, needsFamilyClarification } from './family-scope';
import {mealConflict} from './turn-facts';
import {withinReportedMass} from '../nutrition/reported-mass';
import { recordingReview } from './recording-review';
import {emptyNutritionArchive,preferNutritionArchive,validateNutritionArchive,remainingNutritionContext,mergeModelEstimates} from '../nutrition/archive';
import type {DietNutritionArchive} from './types';
import {estimateProviderNutrition} from '../nutrition/provider-estimates';
import { buildNutritionSummary } from '../nutrition/summary';
import { prepareConversationContext } from './prepare-conversation-context';
import type { ConversationSummarizer } from './conversation-summary';
import type {DailyDietContext} from '../health-insights/daily-diet-context';
import {parseOrThrow} from '../../../contracts/src/common';
import {NutritionContextSchema,NutritionEstimatesSchema,type NutritionEstimate} from '../../../contracts/src/nutrition';
import {renderNutritionReplyResult} from '../nutrition/reply';
import {renderNutritionAdvice} from '../nutrition/advice';
import { SafeError } from '../../../contracts/src/errors';
import type { RunStatus } from './types';

const nextStates: Partial<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ['preparing_inputs'], preparing_inputs: ['assembling_context'], assembling_context: ['calling_model'],
  calling_model: ['executing_tools', 'validating_actions', 'composing_response'], executing_tools: ['calling_model'],
  validating_actions: ['executing_actions', 'calling_model'], executing_actions: ['calling_model', 'composing_response'],
  composing_response: ['completed', 'completed_needs_confirmation'],
};
export function isTerminal(status: RunStatus): boolean { return nextStates[status] === undefined; }
export function assertRunTransition(from: RunStatus, to: RunStatus): void {
  if (from === to) return;
  if (!isTerminal(from) && (nextStates[from]!.includes(to) || ['superseded', 'cancelled', 'failed_retryable', 'failed_terminal'].includes(to))) return;
  throw new SafeError({ code: 'RUN_TRANSITION_INVALID', category: 'conflict', retryable: false, userMessage: '运行状态转换无效。' });
}

import { MODEL_TURN_PROTOCOL, parseModelTurnOutput } from '../../../contracts/src/model-turn';
import { references, type AgentRunStore, type FinalResponse, type ModelTurnRequest, type ModelEngine, type ReplyStream, type RunProgress, type TrustedRunContext } from './types';
import { ContextAssembler } from './context-assembler';
import { ActionExecutor } from '../actions/executor';
import { AgentToolRegistry } from '../tools/registry';
import { ToolExecutor } from '../tools/executor';
import { protocolError } from './references';
import { renderReply, groundFinalReply, renderReadOnlyReply } from './reply-renderer';
import type { RetrievalService } from '../retrieval/service';
import { parseHarnessProfile, restoreHarnessSnapshot, snapshotHarnessProfile, type HarnessProfile } from './harness-profile';
import { allowedToolsForPhase, assertToolRequestsAllowed } from './tool-phase-policy';

export function receiptFallback(run: TrustedRunContext): FinalResponse {
  const text = run.receipts.map(receipt => {
    if (receipt.status === 'succeeded') return `已完成：${receipt.result?.summary ?? '操作已完成。'}`;
    if (receipt.status === 'needs_confirmation') return `请确认：${receipt.confirmation?.prompt ?? '候选尚未生效。'}`;
    if (receipt.status === 'unknown') return '操作结果正在核对，请勿重复提交。';
    if (receipt.status === 'not_executed_superseded') return '新消息到达，这项操作未执行。';
    return '操作未完成，请检查输入或稍后再试。';
  }).join('\n');
  return { protocol: MODEL_TURN_PROTOCOL, kind: 'final_response', schemaVersion: 1, message: { text: text || '处理暂时未完成，请稍后再试。', evidenceRefs: [], receiptRefs: run.receipts.map(receipt => receipt.receiptRef) } };
}
// Only send a fixed diagnostic. Never replay unvalidated output as conversation history.
function formatRetryFor(code: string | undefined): ModelTurnRequest['formatRetry'] {
  switch (code) {
    case 'provider_blank_response': return 'blank';
    case 'provider_invalid_json': return 'json';
    case 'provider_invalid_schema': return 'schema';
    default: return undefined;
  }
}

// Only a standalone confirmation. Other people, dates, changes and compound questions go through the normal dialogue.
function isScaleCheck(text:string) {
  const question = text.replace(/[\s，,。？！?!]+/gu,'')
    .replace(/^(?:刚才|刚刚|这次|这笔|这个)(?:的)?/u,'')
    .replace(/^(?:体重|称重)(?:结果|记录)?(?=记|保|存|入|同|有)/u,'');
  return /^(?:有没(?:有)?|有)(?:记|记录|保存|入档)(?:吗)?$/u.test(question)
    || /^(?:记(?:录|下|上|住)?|保存|存|入档|同步)(?:好|上|下来|成功)?(?:了没(?:有)?|了吗|没有|没|吗|了么)(?:呀|呢)?$/u.test(question);
}

function validateFinalReply(output: unknown, run: TrustedRunContext): FinalResponse {
  const validated = parseModelTurnOutput(output, references(run));
  if (validated.kind !== 'final_response') throw protocolError('FINAL_RESPONSE_REQUIRED');
  return validated;
}
/** Check the declared write outcome against this run's trusted action receipts, never reply wording. */
function dietReplyIssue(output:FinalResponse,request:ModelTurnRequest,run:TrustedRunContext):ModelTurnRequest['dietRetryReason'] {
  if(!request.dietSkill||request.nutritionStage==='estimate')return undefined;
  if(!output.dietWriteStatus)return 'DIET_STATUS_REQUIRED';
  if(output.dietWriteStatus!=='recorded')return undefined;
  const recorded=run.receipts.some(receipt=>{
    if(receipt.status!=='succeeded'||receipt.result?.eventKind!=='diet'||!receipt.result.objectRef||!receipt.result.currentVersion||!run.targetRefs.has(receipt.result.objectRef)||!output.message.receiptRefs.includes(receipt.receiptRef))return false;
    const proposal=run.progress.proposals?.find(proposal=>proposal.proposalKey===receipt.proposalKey&&proposal.action===receipt.action);
    if(!proposal)return false;
    if(proposal.action==='health_event.record')return proposal.payload.eventKind==='diet';
    if(proposal.action==='health_event.composite_record')return proposal.payload.commonEvent.eventKind==='diet';
    // Corrections may replace the event when its subjects change, so a valid
    // receipt can point at a different object than the original target.
    return proposal.action==='health_event.correct'&&run.targetRefs.has(proposal.payload.target.targetRef);
  });
  return recorded?undefined:'DIET_RECEIPT_REQUIRED';
}
/** Restore scopes from persisted successful read results; current records are re-read before summing. */
function queriedDietEventIds(run:TrustedRunContext,results:ModelTurnRequest['toolResults']):string[]{
  return [...new Set(results.flatMap(result=>{
    if(result.status!=='succeeded'||!result.data||typeof result.data!=='object'||Array.isArray(result.data)||result.data.source!=='household_health_records'||!Array.isArray(result.data.records))return[];
    return result.data.records.flatMap(record=>{
      if(!record||typeof record!=='object'||Array.isArray(record)||record.category!=='diet'||record.kind!=='health_event'||record.eventState!=='occurred'||typeof record.targetRef!=='string')return[];
      const id=run.targetRefs.get(record.targetRef);return id?[id]:[];
    });
  }))];
}
export class AgentRunCoordinator {
  readonly #active = new Map<string, AbortController>();
  readonly #executing = new Map<string, Promise<{ status: RunStatus }>>();
  constructor(private readonly dependencies: { store: AgentRunStore; model: ModelEngine; conversationSummarizer?: ConversationSummarizer; preserveModelReply?: boolean; nutrition?: (run:TrustedRunContext,context:DailyDietContext)=>Promise<NutritionEstimate[]>; tools?: AgentToolRegistry; retrieval?: RetrievalService; harnessProfile?: HarnessProfile; now?: () => Date; maxTurns?: number; timeoutMs?: number; pollIntervalMs?: number }) {}
  execute(householdId: string, runId: string, options: { signal?: AbortSignal; stream?: ReplyStream; checkpoint?: () => Promise<void>; finalAttempt?: boolean; lease?: import('./types').TaskLease } = {}): Promise<{ status: RunStatus }> {
    const key = `${householdId}:${runId}`, pending = this.#executing.get(key);
    if (pending) return pending;
    const promise = this.#execute(householdId, runId, options).finally(() => this.#executing.delete(key));
    this.#executing.set(key, promise); return promise;
  }
  supersede(householdId: string, runId: string): void { this.#active.get(`${householdId}:${runId}`)?.abort('superseded'); }
  async #execute(householdId: string, runId: string, options: { signal?: AbortSignal; stream?: ReplyStream; checkpoint?: () => Promise<void>; finalAttempt?: boolean; lease?: import('./types').TaskLease }): Promise<{ status: RunStatus }> {
    const store = this.dependencies.store, snapshot = { ...await store.load(householdId, runId), ...(options.lease ? { lease: options.lease } : {}) };
    if (isTerminal(snapshot.status)) return { status: snapshot.status };
    const controller = new AbortController(); this.#active.set(`${householdId}:${runId}`, controller);
    const cancel = () => controller.abort('cancelled'); options.signal?.addEventListener('abort', cancel, { once: true }); if (options.signal?.aborted) cancel();
    const deadlineAt = new Date(Date.now() + (this.dependencies.timeoutMs ?? 60_000));
    let interrupted: unknown; let checking = false; let finalizing = false; let finalizeDeadline = 0;
    const assertCurrent = async () => {
      const timeout = interrupted instanceof SafeError && interrupted.category === 'timeout';
      if (interrupted && !(finalizing && timeout)) throw interrupted;
      if (controller.signal.aborted && !(finalizing && timeout)) throw new SafeError({ code: controller.signal.reason === 'superseded' ? 'RUN_SUPERSEDED' : 'RUN_CANCELLED', category: 'cancelled', retryable: false, userMessage: '运行已取消。' });
      if ((!finalizing && Date.now() >= deadlineAt.getTime()) || (finalizing && Date.now() >= finalizeDeadline)) throw new SafeError({ code: 'RUN_TIMEOUT', category: 'timeout', retryable: true, userMessage: '处理超时。' });
      try { await options.checkpoint?.(); await store.assertCurrent(snapshot); } catch (error) { interrupted = error; controller.abort('superseded'); throw error; }
    };
    const monitor = setInterval(() => { if (!finalizing && !checking) { checking = true; void assertCurrent().catch(error => { interrupted = error; controller.abort(); }).finally(() => { checking = false; }); } }, this.dependencies.pollIntervalMs ?? 100);
    const run: TrustedRunContext = { ...snapshot, signal: controller.signal, deadlineAt, memberRefs: new Map(), evidenceRefs: new Map(),urlRefs:new Map(), targetRefs: new Map(), confirmationRefs: new Map(), confirmationActionTypes: new Map(), receipts: structuredClone(snapshot.progress.receipts), allowedTools: new Set(), allowedActions: new Set(), assertCurrent };
    let progress: RunProgress = run.progress;
    let replyPublished = snapshot.replyPublished ?? false;
    const transition = async (next: RunStatus) => { await assertCurrent(); run.status = await store.transition(run, next, 'agent_step'); };
    const terminalize = async (status: RunStatus, reason: string): Promise<RunStatus> => {
      try { return await store.transition(run, status, reason); }
      catch (error) {
        if (status === 'cancelled' || !(error instanceof SafeError) || error.code !== 'TASK_CANCELLED') throw error;
        // Cancellation may commit after the catch chose its outcome. Retry only cancellation cleanup,
        // once; the store rechecks owner, version and expiry under the task lock on this attempt.
        return store.transition(run, 'cancelled', 'TASK_CANCELLED');
      }
    };
    try {
      await assertCurrent();
      if (run.status === 'queued') await transition('preparing_inputs');
      if (run.status === 'preparing_inputs') await transition('assembling_context');
      const registry = this.dependencies.tools ?? new AgentToolRegistry();
      const installedTools = registry.entries().map(tool => tool.name);
      let profile: HarnessProfile | undefined;
      try {
        profile = run.progress.harness ? restoreHarnessSnapshot(run.progress.harness, installedTools).profile
          : this.dependencies.harnessProfile ? parseHarnessProfile(this.dependencies.harnessProfile, installedTools) : undefined;
      } catch { throw new SafeError({ code: 'HARNESS_CONFIG_INVALID', category: 'configuration', retryable: false, userMessage: '运行配置无效，请管理员检查。原始消息已保存。' }); }
      if (profile && !run.progress.harness) {
        run.progress.harness = snapshotHarnessProfile(profile);
        await store.saveProgress(run, run.progress);
      }
      let request = await new ContextAssembler(store, registry, this.dependencies.retrieval, this.dependencies.now).assemble(run);
      if(profile) request.availableTools=allowedToolsForPhase(profile,'decision',request.availableTools);
      const currentText = request.messages.find(m => m.evidenceRef === request.currentMessageRef)?.text ?? '';
      const alias = personalAlias(currentText);
      const review = store.dietDay && this.dependencies.preserveModelReply && profile?.skills?.diet?.enabled !== false
        ? dietReview(request, currentText) : undefined;
      // Revalidate on retry, even when the rest of the conversation came from a saved snapshot.
      const scale = await store.previousScaleReading?.(run);
      if (scale) {
        const memberRef = scale.status==='effective'
          ? [...run.memberRefs].find(([,id])=>id===scale.subjectId)?.[0] : undefined;
        request.previousScaleReading = scale.status==='effective' && memberRef
          ? {status:'effective', memberRef, kg:scale.kg, measuredAt:scale.measuredAt}
          : {status:'unavailable'};
      }
      const scaleCheck = scale && !request.attachmentMessageRefs?.length && !run.receipts.length &&
        !progress.proposals?.length && !request.toolResults.length && isScaleCheck(currentText);
      if (!scaleCheck && !alias && !review && !needsFamilyClarification(request)) request=await prepareConversationContext(run,request,store,this.dependencies.conversationSummarizer);
      if (run.progress.recordingReview) request.recordingReview = run.progress.recordingReview;
      if(run.progress.dietRepairReason)request.dietRetryReason=run.progress.dietRepairReason;
      const actions = new ActionExecutor(store), tools = new ToolExecutor(registry, undefined, store);
      if (run.status === 'assembling_context') await transition('calling_model');
      // Saved proposals are replayed through service idempotency, never regenerated by a model.
      if (progress.proposals && ['validating_actions', 'executing_actions'].includes(run.status)) {
        if (run.status === 'validating_actions') await transition('executing_actions');
        const pending = progress.proposals.filter(proposal => !run.receipts.some(receipt => receipt.proposalKey === proposal.proposalKey));
        if (pending.length) await actions.executeBatch(run, pending);
        run.progress = progress = { ...progress, receipts: structuredClone(run.receipts) }; await store.saveProgress(run, progress);
      }
      if (run.status === 'executing_tools') await transition('calling_model');
      if (run.receipts.length && run.status !== 'composing_response') await transition('composing_response');
      const maxTurns = Math.min(this.dependencies.maxTurns ?? profile?.limits.maxTurns ?? 12, profile?.limits.maxTurns ?? 16);
      let nutritionLoaded=false,nutritionExpected=false;
      let reviewed: DietDay | undefined;
      const readReview = async (): Promise<DietDay> => {
        if (!review || review === 'clarify' || !store.dietDay) throw protocolError('DIET_SCOPE_UNAVAILABLE');
        const days = await Promise.all(review.dates.map(date => store.dietDay!(run, review.memberRef, date)));
        if (days.flatMap(day => day.context.groups.flatMap(group => group.items)).length > 128) throw protocolError('DIET_SCOPE_TOO_LARGE');
        return { context: parseOrThrow(NutritionContextSchema, {
          groups: days.flatMap(day => day.context.groups), coverageNotes: days.flatMap(day => day.context.coverageNotes),
        }), records: days.flatMap(day => day.records) };
      };
      let draft: { pending: DailyDietContext; parts: DailyDietContext; known: NutritionEstimate[]; archive: DietNutritionArchive } | undefined;

      let queriedDietIds=queriedDietEventIds(run,request.toolResults);
      const persistNutrition=async(values:DietNutritionArchive):Promise<DietNutritionArchive>=>{
        if(!request.nutritionContext||!store.saveDietNutrition)return values;
        try{
          const stored=validateNutritionArchive(request.nutritionContext,await store.saveDietNutrition(run,request.nutritionContext,values));
          return preferNutritionArchive(stored,values);
        }catch{return values;} // Committed food facts survive an unavailable derived-data store.
      };
      const saveCombined = async (estimates: NutritionEstimate[]) => {
        if (!draft) return;
        const combined = combineFoodEstimates(draft.pending, draft.known, estimates);
        const saved = await persistNutrition(preferNutritionArchive(draft.archive, combined));
        request.providerNutritionEstimates = saved.providerEstimates;
        request.savedNutritionModelEstimates = saved.modelEstimates;
        run.progress = progress = { ...progress, providerNutritionEstimates: saved.providerEstimates, nutritionModelEstimates: saved.modelEstimates };
        await store.saveProgress(run, progress);
        draft = undefined;
      };
      const ledgerText = () => {
        if (!request.nutritionContext?.groups.length) return '暂时无法核实饮食明细，不能确定合计。';
        const summary = buildNutritionSummary(request.nutritionContext, request.savedNutritionModelEstimates ?? [], request.providerNutritionEstimates ?? []);
        return renderDietLedger(request.nutritionContext, summary, request.members, reviewed?.records, !!review && review !== 'clarify' && review.detail, !!review && review !== 'clarify' && review.sourceDates);
      };
      const loadNutrition=async()=>{
        if(nutritionLoaded)return;
        nutritionLoaded=true;
        const successful=run.receipts.filter(receipt=>receipt.status==='succeeded');
        nutritionExpected=(progress.proposals??[]).some(proposal=>successful.some(receipt=>receipt.proposalKey===proposal.proposalKey)&&((proposal.action==='health_event.record'&&proposal.payload.eventKind==='diet'&&proposal.payload.eventState==='occurred')||(proposal.action==='health_event.composite_record'&&proposal.payload.commonEvent.eventKind==='diet')));
        const ids=successful.flatMap(receipt=>{const ref=receipt.result?.objectRef;const id=ref?run.targetRefs.get(ref):undefined;return id?[id]:[];});
        const previousNutritionContext=progress.nutritionContext;
        const editing = review && review !== 'clarify' && review.action && successful.some(r => r.action === review.action);
        if(reviewed || editing || ((ids.length||queriedDietIds.length)&&store.dailyDietContext)){
          try{
            if (editing) reviewed = await readReview();
            request.nutritionContext=reviewed?.context ?? parseOrThrow(NutritionContextSchema,await store.dailyDietContext!(run,[...new Set(ids.length?ids:queriedDietIds)]));
            if(!ids.length)request.nutritionContext={...request.nutritionContext,groups:request.nutritionContext.groups.map(group=>({...group,items:group.items.map(item=>({...item,isCurrent:false}))}))};
            run.progress=progress={...progress,nutritionContext:request.nutritionContext};
            if(JSON.stringify(previousNutritionContext)!==JSON.stringify(request.nutritionContext)){delete progress.providerNutritionEstimates;delete progress.nutritionModelEstimates;}
            await store.saveProgress(run,progress);
            nutritionExpected ||= request.nutritionContext.groups.length>0;
          }catch{ /* Nutrition cannot undo committed facts. */ }
          await assertCurrent();
          if(request.nutritionContext){
            let archive=emptyNutritionArchive(), archiveUnavailable=false;
            try{if(store.loadDietNutrition)archive=validateNutritionArchive(request.nutritionContext,await store.loadDietNutrition(run,request.nutritionContext));}catch{ archiveUnavailable=true; }
            if (reviewed && !run.receipts.length) {
              request.providerNutritionEstimates = archive.providerEstimates;
              request.savedNutritionModelEstimates = archive.modelEstimates;
              return;
            }
            const missing=remainingNutritionContext(request.nutritionContext,archive);
            // After an edit or failed archive read, never reprice unrelated meals.
            const pending = this.dependencies.preserveModelReply && (editing || archiveUnavailable)
              ? { ...missing, groups: missing.groups.map(group => ({ ...group, items: group.items.filter(item =>
                item.isCurrent || (editing && review.action === 'health_event.correct' && reviewed?.records.some(row =>
                  row.eventRef === item.eventRef && ids.includes(row.eventId)))) })).filter(group => group.items.length) }
              : missing;
            if (this.dependencies.preserveModelReply) {
              request.providerNutritionEstimates = archive.providerEstimates;
              request.savedNutritionModelEstimates = archive.modelEstimates;
              if (!pending.groups.length) return;
              const parts = splitFoodContext(pending);
              let known: NutritionEstimate[];
              try {
                known = parseOrThrow(NutritionEstimatesSchema, this.dependencies.nutrition
                  ? await this.dependencies.nutrition(run, parts)
                  : await estimateProviderNutrition(run, parts, async () => undefined));
              } catch {
                known = await estimateProviderNutrition(run, parts, async () => undefined);
              }
              await assertCurrent();
              draft = { pending, parts, known, archive };
              const covered = new Set(known.map(item => item.eventRef));
              if (!parts.groups.some(group => group.items.some(i => i.intakeStatus === 'reported' && !covered.has(i.eventRef)))) {
                await saveCombined([]);
              }
              return;
            }
            try{
              const reusable=JSON.stringify(previousNutritionContext)===JSON.stringify(request.nutritionContext)?progress.providerNutritionEstimates:undefined;
              request.providerNutritionEstimates=parseOrThrow(NutritionEstimatesSchema,reusable??(pending.groups.length?(this.dependencies.nutrition?await this.dependencies.nutrition(run,pending):await estimateProviderNutrition(run,pending,async()=>undefined)):[]));
              run.progress=progress={...progress,providerNutritionEstimates:request.providerNutritionEstimates};
              await store.saveProgress(run,progress);
            }catch{
              // Explicit labels remain usable even when the external food provider is unavailable.
              request.providerNutritionEstimates=await estimateProviderNutrition(run,pending,async()=>undefined);
              run.progress=progress={...progress,providerNutritionEstimates:request.providerNutritionEstimates};
              await store.saveProgress(run,progress);
            }
            const combined=await persistNutrition(preferNutritionArchive(archive,{providerEstimates:request.providerNutritionEstimates??[],modelEstimates:[]}));
            request.providerNutritionEstimates=combined.providerEstimates;
            request.savedNutritionModelEstimates=combined.modelEstimates;
            run.progress=progress={...progress,providerNutritionEstimates:combined.providerEstimates};
            await store.saveProgress(run,progress);
            await assertCurrent();
          }
        }
      };
      const complete = async (response: FinalResponse): Promise<{ status: RunStatus }> => {
        await loadNutrition();
        if (this.dependencies.preserveModelReply && progress.fallback_template_used && nutritionExpected) {
          await saveCombined([]);
          const text = response.message.text + '\n\n' + ledgerText();
          if (text.length <= 16000) response = { ...response, message: { ...response.message, text } };
        }
        if(request.nutritionContext&&!this.dependencies.preserveModelReply&&response.nutritionEstimates){
          const checked=buildNutritionSummary(request.nutritionContext,response.nutritionEstimates,request.providerNutritionEstimates??[]);
          const model=mergeModelEstimates(request.savedNutritionModelEstimates??[],checked.modelEstimatesAccepted?response.nutritionEstimates:[]).filter(item=>!request.providerNutritionEstimates?.some(value=>value.eventRef===item.eventRef));
          const stored=await persistNutrition({providerEstimates:request.providerNutritionEstimates??[],modelEstimates:model});
          request.providerNutritionEstimates=stored.providerEstimates;request.savedNutritionModelEstimates=stored.modelEstimates;
        }
        if(nutritionExpected && !this.dependencies.preserveModelReply){
          const nutrition=renderNutritionReplyResult(request.nutritionContext,mergeModelEstimates(request.savedNutritionModelEstimates??[],response.nutritionEstimates??[]),request.members,{providerEstimates:request.providerNutritionEstimates??[],...(request.identity?{operatorMemberRef:request.identity.operatorMemberRef}:{}),now:this.dependencies.now?.()??new Date()});
          const covered=request.nutritionContext?.currentEntriesComplete===true&&nutrition.includesAllCurrentRecords;
          const otherReceipts=covered?run.receipts.filter(receipt=>{
            const proposal=(progress.proposals??[]).find(item=>item.proposalKey===receipt.proposalKey&&item.action===receipt.action);
            const diet=proposal?.action==='health_event.record'?proposal.payload.eventKind==='diet'&&proposal.payload.eventState==='occurred':proposal?.action==='health_event.composite_record'&&proposal.payload.commonEvent.eventKind==='diet';
            return !(receipt.status==='succeeded'&&diet);
          }):run.receipts;
          const other=covered?(otherReceipts.length?groundFinalReply('',otherReceipts,progress.proposals??[],request.members,request.pendingConfirmations):''):response.message.text;
          let text=[...(covered?[nutrition.text,other]:[other,nutrition.text])].filter(Boolean).join('\n\n');
          // Preserve every operation outcome if a large nutrition block would crowd it out.
          if(text.length>16_000){const room=16_000-response.message.text.length-2;text=response.message.text+(room>=nutrition.text.length?'\n\n'+nutrition.text:room>=25?'\n\n营养摘要过长，暂不可用。':'');}
          const advice=request.nutritionContext?.groups.length?renderNutritionAdvice(response.nutritionAdvice):'';
          if(advice&&text.length+advice.length+2<=16_000)text+='\n\n'+advice;
          response={...response,message:{...response.message,text}};
        }
        const output = validateFinalReply(response, run);
        await assertCurrent();
        const status = (profile || !progress.fallback_template_used) && run.receipts.some(receipt => receipt.status === 'needs_confirmation') ? 'completed_needs_confirmation' : 'completed';
        await store.publishValidatedReply(run, output); replyPublished = true;
        await assertCurrent(); await store.saveResponse(run, output, progress, status); return { status };
      };
      const directReply = async (text: string) => {
        if (run.status !== 'composing_response') await transition('composing_response');
        return complete({ protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'final_response',
          message: { text, evidenceRefs: [], receiptRefs: [] } });
      };
      if (scaleCheck) {
        if (scale.status!=='effective' || request.previousScaleReading?.status!=='effective') {
          return await directReply('无法确认刚才的称重记录是否仍然有效。');
        }
        const subject=scale.subjectId===run.actor.operatorMemberId ? '你' : scale.name;
        return await directReply('已记录，'+subject+'这次的体重是 '+scale.kg+' 公斤。');
      }
      if (alias && !run.receipts.length) {
        if (alias.mode === 'help' || request.attachmentMessageRefs?.length) {
          return await directReply('请单独发文字，比如“确认称呼：老大=小明”或“取消称呼：老大=小明”。');
        }
        if (alias.mode === 'preview') {
          return await directReply('你希望用“' + alias.alias + '”称呼' + alias.name + '吗？要保存，请回复“确认称呼：' + alias.alias + '=' + alias.name + '”。');
        }
        if (!store.changePersonalAlias) throw protocolError('PERSONAL_ALIAS_UNAVAILABLE');
        return await directReply(aliasReply[await store.changePersonalAlias(run)]);
      }
      if (needsFamilyClarification(request) && !run.receipts.length) {
        return await directReply(request.memberScope?.status === 'ambiguous'
          ? '这个称呼对应好几位家人。你指的是哪一位？请告诉我名字。'
          : '我还没法确定你说的是哪位家人。可以告诉我名字吗？');
      }
      if (review && !run.receipts.length) {
        if (review === 'clarify') return await directReply('请明确要核对的成员、日期和餐次。我还没有修改记录。');
        try { reviewed = await readReview(); }
        catch { return await directReply('暂时无法核实饮食记录，不能确认合计，也没有更改记录。'); }
        if (!review.action) {
          await loadNutrition();
          return await directReply(ledgerText());
        }
        const choice = selectDietEdit(reviewed, currentText, review);
        if (!choice) return await directReply('无法唯一确定要修改的整条记录。请说明日期、餐次和具体食物。我还没有修改记录。');
        request.dietEdit = choice.edit;
        run.targetRefs.set(choice.edit.targetRef, choice.eventId);
        run.progress = progress = { ...progress, objectBindings: { ...progress.objectBindings, [choice.edit.targetRef]: choice.eventId } };
        await store.saveProgress(run, progress);
        request.availableActions = request.availableActions.filter(action => action.name === choice.edit.action);
        request.availableTools = [];
        reviewed = undefined;
      }
      let formatRetry = formatRetryFor(progress.attemptErrors?.at(-1)?.code);
      let retriedComposition = false;
      for (let turn = (profile ? run.progress.harnessModelTurns ?? 0 : 0) + 1; turn <= maxTurns; turn++) {
        await assertCurrent();
        const composing = run.status === 'composing_response';
        if(composing){
          await loadNutrition();
          if(this.dependencies.preserveModelReply&&request.nutritionContext?.groups.length){
            request.nutritionSummary=buildNutritionSummary(request.nutritionContext,mergeModelEstimates(request.savedNutritionModelEstimates??[],progress.nutritionModelEstimates??[]),request.providerNutritionEstimates??[]);
            request.nutritionStage = draft ? 'estimate' : 'final';
            if (reviewed && !draft && review && review !== 'clarify' && review.action) {
              const done = review.action === 'health_event.retract' ? '已撤回这条饮食记录。' : '已更正这条饮食记录。';
              return await complete({ ...receiptFallback(run), message: {
                text: done + '\n' + ledgerText(), receiptRefs: run.receipts.map(r => r.receiptRef), evidenceRefs: [],
              } });
            }
          }
        }
        request = { ...request, purpose: composing ? 'compose_final_response' : 'decide_next_step', priorReceipts: structuredClone(run.receipts), ...(composing ? { availableTools: [], availableActions: [] } : {}) };
        if (profile) {
          request.remainingToolCalls = composing ? 0 : Math.max(0, profile.tools.maxCalls - (run.progress.harnessToolRequests ?? 0));
          request.availableTools = request.remainingToolCalls === 0 ? [] : allowedToolsForPhase(profile, composing ? 'finalResponse' : 'decision', request.availableTools);
          run.allowedTools.clear();
          for (const tool of request.availableTools) run.allowedTools.add(`${tool.name}/v${tool.version}`);
        }
        const noMoreLookups = !composing && request.remainingToolCalls === 0 &&
          (run.progress.harnessToolRequests ?? 0) > 0 && turn < maxTurns;
        let output;
        let usedFallback=false;
        try {
          if (profile) { run.progress.harnessModelTurns = turn; await store.saveProgress(run, run.progress); }
          delete run.progress.modelCallId;
          let audited = false;
          const auditRawOutput = async (value: unknown) => { await assertCurrent(); await store.recordModelOutput?.(run, value, turn); audited = true; };
          const input = draft && request.nutritionStage === 'estimate'
            ? { ...request, nutritionContext: draft.parts, providerNutritionEstimates: draft.known }
            : request;
          const modelInput = profile && formatRetry ? { ...input, formatRetry } : input;
          formatRetry = undefined;
          const raw = await abortable(this.dependencies.model.invoke(run, modelInput, turn, undefined, auditRawOutput), run.signal);
          await assertCurrent(); if (!audited) await auditRawOutput(raw);
          output = parseModelTurnOutput(raw, references(run));
          if (composing && output.kind !== 'final_response') throw protocolError('FINAL_RESPONSE_REQUIRED');
          if (!composing && request.dietEdit && (output.kind !== 'action_proposals' ||
              !matchesDietEdit(request.dietEdit, output.proposals, request.currentMessageRef, currentText))) {
            if (output.kind === 'action_proposals') await store.rejectActions?.(run, 'DIET_EDIT_MISMATCH');
            return await directReply('未能核对要修改的原记录和改动内容，本次没有修改。请说明日期、餐次和具体食物。');
          }
          if (!composing && familyScopeConflict(request, output)) {
            if (output.kind === 'action_proposals') await store.rejectActions?.(run, 'FAMILY_SUBJECT_MISMATCH');
            return await directReply('我没能核对上这位家人的身份。请用名字说一下你指的是谁。');
          }
          if (profile && !composing) {
            const conflict = output.kind==='action_proposals' ? mealConflict(request,output.proposals) : undefined;
            if (conflict && (request.recordingReview || turn + 1 >= maxTurns)) {
              await store.rejectActions?.(run, 'MEAL_FACT_CONFLICT');
              if (turn >= maxTurns) throw protocolError('MEAL_FACT_CONFLICT');
              run.progress = progress = {...progress, recordingReview:conflict};
              await store.saveProgress(run, progress);
              request = {...request, recordingReview:conflict};
              await transition('composing_response');
              continue;
            }
            const review = conflict ?? (turn + 1 < maxTurns ? recordingReview(request, output) : undefined);
            if (review) {
              if (output.kind === 'action_proposals') await store.rejectActions?.(run, 'RECORDING_RECHECK');
              run.progress = progress = {...progress, recordingReview:review};
              await store.saveProgress(run, progress);
              request = {...request, recordingReview:review};
              continue;
            }
          }
          if(output.kind==='final_response'){
            const issue=dietReplyIssue(output,request,run);
            if(issue){
              if(!composing&&(run.progress.dietRepairAttempts??0)<1){
                run.progress=progress={...run.progress,dietRepairAttempts:1,dietRepairReason:issue};
                await store.saveProgress(run,progress);
                request={...request,dietRetryReason:issue};
                continue;
              }
              throw protocolError(issue);
            }
          }
          if (output.kind === 'final_response' && !this.dependencies.preserveModelReply) {
            const fallback = run.receipts.length ? receiptFallback(run) : undefined;
            let rendered = profile && run.receipts.length
              ? groundFinalReply(output.message.text, run.receipts, progress.proposals ?? [], request.members, request.pendingConfirmations)
              : renderReply(output.message.text, fallback?.message.text, request.toolResults, run.receipts);
            if (profile && !run.receipts.length) {
              rendered = renderReadOnlyReply(output.message.text);

            }
            output = { ...output, message: { ...output.message, text: rendered } };
            if (fallback && rendered === fallback.message.text) run.progress = progress = { ...progress, fallback_template_used: true, fallback_template_version: 1 };
          }
        } catch (error) {
          if (error instanceof SafeError && ['validation', 'protocol'].includes(error.category)) await store.rejectActions?.(run, error.code);
          const timeout = interrupted instanceof SafeError && interrupted.code === 'RUN_TIMEOUT' ? interrupted : error instanceof SafeError && error.code === 'RUN_TIMEOUT' ? error : undefined;
          if (composing && run.receipts.length && timeout && (!interrupted || interrupted === timeout)) { interrupted = timeout; finalizing = true; finalizeDeadline = Date.now() + 5_000; }
          await assertCurrent();
          if (noMoreLookups && error instanceof SafeError && error.code === 'TOOL_NOT_ALLOWED') {
            await transition('composing_response');
            continue;
          }
          if (!composing) throw error;
          // Only repeat the read-only draft, within the existing turn and time limits.
          if (profile && this.dependencies.preserveModelReply && !retriedComposition && turn < maxTurns &&
              error instanceof SafeError && (formatRetryFor(error.code) || ['MODEL_OUTPUT_INVALID',
                'RECEIPT_REFERENCE_INVALID', 'RECEIPT_REFERENCE_COVERAGE_INVALID'].includes(error.code))) {
            formatRetry = formatRetryFor(error.code) ?? (request.nutritionStage ? 'schema' : undefined);
            retriedComposition = true;
            continue;
          }
          if (!run.receipts.length) throw error;
          usedFallback=true; output = receiptFallback(run); run.progress = progress = { ...progress, fallback_template_used: true, fallback_template_version: 1, final_model_error: error instanceof SafeError ? error.code : 'FINAL_MODEL_FAILED' };
          if (profile) output.message.text = groundFinalReply(output.message.text, run.receipts, progress.proposals ?? [], request.members, request.pendingConfirmations);
        }
        if (output.kind === 'tool_requests') {
          if (noMoreLookups) {
            await transition('composing_response');
            continue;
          }
          if (profile) {
            assertToolRequestsAllowed(profile, composing ? 'finalResponse' : 'decision', registry.entries(), output.requests, run.progress.harnessToolRequests ?? 0);
            run.progress.harnessToolRequests = (run.progress.harnessToolRequests ?? 0) + output.requests.length;
            await store.saveProgress(run, run.progress);
          }
          await transition('executing_tools'); const results = await tools.executeBatch(run, output.requests);
          request = { ...request, toolResults: [...request.toolResults, ...results] };
          const healthResults=results.filter(result=>result.status==='succeeded'&&result.data&&typeof result.data==='object'&&!Array.isArray(result.data)&&result.data.source==='household_health_records');
          if(healthResults.length){
            queriedDietIds=queriedDietEventIds(run,request.toolResults);
            nutritionLoaded=false;
            delete request.nutritionContext;delete request.savedNutritionModelEstimates;delete request.providerNutritionEstimates;delete request.nutritionSummary;delete request.nutritionStage;
          }
          run.progress=progress={...run.progress,toolResults:structuredClone(request.toolResults)};
          await store.saveProgress(run,run.progress); await transition('calling_model'); continue;
        }
        if (output.kind === 'action_proposals') {
          await transition('validating_actions'); run.progress = progress = { ...progress, ...(run.progress.modelCallId ? { modelCallId: run.progress.modelCallId } : {}), proposals: output.proposals }; await store.saveProgress(run, progress);
          await transition('executing_actions'); await actions.executeBatch(run, output.proposals);
          run.progress = progress = { ...progress, receipts: structuredClone(run.receipts) }; await store.saveProgress(run, progress); await transition('composing_response'); continue;
        }
        if (request.nutritionStage === 'estimate' && !usedFallback && draft) {
          const savedRefs = new Set([...draft.archive.providerEstimates,...draft.archive.modelEstimates].map(item => item.eventRef));
          const fresh = (output.nutritionEstimates ?? []).filter(item => !savedRefs.has(item.eventRef));
          const summary = buildNutritionSummary(draft.parts, fresh, draft.known);
          await saveCombined(summary.modelEstimatesAccepted ? withinReportedMass(draft.parts, fresh) : []);
          continue;
        }
        if (run.status !== 'composing_response') {
          await transition('composing_response');
          // A read-only diet query also needs a scoped ledger before its final answer.
          if(this.dependencies.preserveModelReply&&queriedDietIds.length)continue;
        }
        return await complete(output);
      }
      if (profile && run.receipts.length && run.status === 'composing_response') {
        const fallback = receiptFallback(run);
        fallback.message.text = groundFinalReply(fallback.message.text, run.receipts, progress.proposals ?? [], request.members, request.pendingConfirmations);
        run.progress = progress = { ...progress, fallback_template_used: true, fallback_template_version: 1, final_model_error: 'MODEL_TURN_BUDGET_EXCEEDED' };
        return await complete(fallback);
      }
      throw protocolError('MODEL_TURN_BUDGET_EXCEEDED');
    } catch (error) {
      const safe = (interrupted ?? error) instanceof SafeError ? (interrupted ?? error) as SafeError : new SafeError({ code: 'AGENT_FAILED', category: 'internal', retryable: true, userMessage: '处理暂时不可用。' });
      if (safe.code === 'STALE_TASK_LEASE') throw safe;
      const status = safe.code === 'RUN_SUPERSEDED' ? 'superseded' : safe.code === 'RUN_CANCELLED' || safe.code === 'TASK_CANCELLED' ? 'cancelled' : safe.retryable ? 'failed_retryable' : 'failed_terminal';
      if (status === 'failed_retryable' && !options.finalAttempt && !replyPublished) {
        run.progress = progress = { ...progress, receipts: structuredClone(run.receipts), attemptErrors: [...(progress.attemptErrors ?? []), { code: safe.code, at: new Date().toISOString() }].slice(-32) };
        try { await store.saveProgress(run, progress); return { status }; }
        catch (error) {
          if (!(error instanceof SafeError) || error.code !== 'TASK_CANCELLED') throw error;
          return { status: await terminalize('cancelled', 'TASK_CANCELLED') };
        }
      }
      const persisted = await terminalize(status === 'failed_retryable' ? 'failed_terminal' : status, safe.code); return { status: persisted };
    } finally { clearInterval(monitor); options.signal?.removeEventListener('abort', cancel); this.#active.delete(`${householdId}:${runId}`); }
  }
}
async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => { onAbort = () => reject(new SafeError({ code: 'RUN_CANCELLED', category: 'cancelled', retryable: false, userMessage: '运行已取消。' })); signal.addEventListener('abort', onAbort, { once: true }); if (signal.aborted) onAbort(); });
  try { return await Promise.race([promise, stopped]); } finally { signal.removeEventListener('abort', onAbort); }
}
