import {loadDietNutrition,saveDietNutrition} from './diet-nutrition-store';
import { ToolExecutionResultSchema } from '../../../contracts/src/tools';
import { ConversationSummarySchema, type ConversationSummary } from '../../../application/src/agent/conversation-summary';
import { readFamilyActivity } from './family-activity-reader';
import { selectFamilyUpdates } from '../../../application/src/agent/skills/family-updates';
import {readDailyDietContext,readDietDay} from './daily-diet-context-reader';
import {NutritionContextSchema,NutritionEstimatesSchema} from '../../../contracts/src/nutrition';
import { readFamilyRoster } from './family-roster';
import { changePersonalAlias } from './personal-alias-store';
import { sql, type Kysely, type Transaction } from 'kysely';
import { createHash } from 'node:crypto';
import { v7 } from 'uuid';
import { Type } from '@sinclair/typebox';
import { ActionProposalSchema, ExecutionReceiptSchema } from '../../../contracts/src/actions';
import { parseOrThrow, StrictObject, JsonValueRef, SafeIdentifierSchema, StrictDictionary, UUIDSchema } from '../../../contracts/src/common';
import { SafeError } from '../../../contracts/src/errors';
import { assertRunTransition, isTerminal } from '../../../application/src/agent/run-coordinator';
import type { AgentRunStore, RunIdentity, RunProgress, RunStatus } from '../../../application/src/agent/types';
import { resolveReferences } from '../../../application/src/agent/references';
import type { ExecutionReceipt } from '../../../contracts/src/actions';
import { fingerprint, json } from '../../../application/src/ports/context';
import { createRepositories } from './repositories';
import type { DatabaseSchema } from './schema';
import { appendMemberEvent } from './event-store';
import { previousScaleReading, SCALE_MESSAGE_PREFIX } from './scale-record';
import { supersedeVisibleReply } from './reply-lifecycle';
import { HarnessSnapshotSchema } from '../../../application/src/agent/harness-profile';

const BindingsSchema = StrictDictionary(SafeIdentifierSchema, UUIDSchema, { maxProperties: 256 });
const boundedContextJsonSchema=(id:string)=>Type.Recursive(Self=>Type.Union([Type.Null(),Type.Boolean(),Type.Number(),Type.String({maxLength:4_000}),Type.Array(Self,{maxItems:64}),Type.Record(Type.String({minLength:1,maxLength:128}),Self,{maxProperties:64})]),{$id:id});
const DetailsSchema=boundedContextJsonSchema('RunProgressDetails');
const MemberDetailSchema=boundedContextJsonSchema('RunProgressMemberDetail');
const SourceEvidenceSchema=boundedContextJsonSchema('RunProgressSourceEvidence');
const RetrievedContextItemSchema = StrictObject({
  kind: Type.Union([Type.Literal('health_event'), Type.Literal('memory'), Type.Literal('family_knowledge'), Type.Literal('summary'), Type.Literal('examination_item')]),
  status: Type.Union([Type.Literal('effective'), Type.Literal('pending_confirmation')]),
  text: Type.String({ maxLength: 32_000 }),
  memberRefs: Type.Array(SafeIdentifierSchema, { maxItems: 64 }),
  recordedByMemberRef: Type.Optional(SafeIdentifierSchema),
  occurredAt: Type.Optional(Type.String({ maxLength: 64 })),
  timePrecision: Type.Optional(Type.String({maxLength:32})), timezone: Type.Optional(Type.String({maxLength:64})), originalTimeExpression: Type.Optional(Type.String({maxLength:256})),
  category: Type.Optional(Type.String({ maxLength: 128 })),
  eventState: Type.Optional(Type.Union([Type.Literal('planned'), Type.Literal('ongoing'), Type.Literal('occurred'), Type.Literal('cancelled')])),
  householdEvent: Type.Boolean(),
  currentVersion: Type.Integer({ minimum: 1 }),
  details: Type.Optional(DetailsSchema),
  memberDetails: Type.Optional(Type.Array(MemberDetailSchema, { maxItems: 64 })),
  sourceEvidence: Type.Optional(Type.Array(SourceEvidenceSchema, { maxItems: 128 })),
  evidenceRefs: Type.Array(SafeIdentifierSchema, { maxItems: 128 }),
  targetRef: SafeIdentifierSchema,
});
const RetrievalCoverageSchema = StrictObject({
  truncated: Type.Boolean(),
  truncationReasons: Type.Array(Type.String({ maxLength: 128 }), { maxItems: 16 }),
  candidateCount: Type.Integer({ minimum: 0 }),
  expandedCount: Type.Integer({ minimum: 0 }),
  includedCount: Type.Integer({ minimum: 0 }),
});
const DailyReminderSchema = StrictObject({ instanceId: UUIDSchema, reminderId: UUIDSchema, content: Type.String({ minLength: 1, maxLength: 2_000 }), scheduledAt: Type.String({ maxLength: 64 }), status: Type.Union([Type.Literal('due'), Type.Literal('overdue'), Type.Literal('upcoming')]) });
const ProgressSchema = StrictObject({
  recordingReview: Type.Optional(Type.Union([Type.Literal('measurements'),Type.Literal('meal'),Type.Literal('exercise'),Type.Literal('mealDetails'),Type.Literal('mealDate')])),
  dietRepairAttempts: Type.Optional(Type.Integer({minimum:0,maximum:1})), dietRepairReason: Type.Optional(Type.Union([Type.Literal('DIET_STATUS_REQUIRED'),Type.Literal('DIET_RECEIPT_REQUIRED')])), toolResults: Type.Optional(Type.Array(ToolExecutionResultSchema,{maxItems:32})), conversationSummary: Type.Optional(ConversationSummarySchema), conversationSummaryStatus: Type.Optional(Type.Union([Type.Literal('generated'),Type.Literal('reused'),Type.Literal('unavailable'),Type.Literal('empty')])), nutritionContext: Type.Optional(NutritionContextSchema), providerNutritionEstimates: Type.Optional(NutritionEstimatesSchema), nutritionModelEstimates: Type.Optional(NutritionEstimatesSchema), harness: Type.Optional(HarnessSnapshotSchema), harnessModelTurns: Type.Optional(Type.Integer({ minimum: 0, maximum: 16 })), harnessToolRequests: Type.Optional(Type.Integer({ minimum: 0, maximum: 8 })), modelCallId: Type.Optional(UUIDSchema), toolAttempts: Type.Optional(Type.Integer({ minimum: 0 })), inputSnapshot: Type.Optional(JsonValueRef), dailyReminders: Type.Optional(Type.Array(DailyReminderSchema, { maxItems: 32 })), objectBindings: Type.Optional(BindingsSchema), confirmationBindings: Type.Optional(BindingsSchema),toolEvidenceBindings:Type.Optional(BindingsSchema), retrievalContext: Type.Optional(Type.Array(RetrievedContextItemSchema, { maxItems: 128 })), retrievalTargetBindings: Type.Optional(BindingsSchema), retrievalEvidenceBindings: Type.Optional(BindingsSchema), retrievalCoverage: Type.Optional(RetrievalCoverageSchema), finalResponse: Type.Optional(JsonValueRef), attemptErrors: Type.Optional(Type.Array(StrictObject({ code: Type.String(), at: Type.String() }), { maxItems: 32 })), receipts: Type.Array(ExecutionReceiptSchema, { maxItems: 128 }), proposals: Type.Optional(Type.Array(ActionProposalSchema, { maxItems: 128 })), fallback_template_used: Type.Optional(Type.Boolean()), fallback_template_version: Type.Optional(Type.Integer()), final_model_error: Type.Optional(Type.String({ maxLength: 128 })) });
const progressOf = (value: unknown): RunProgress => {
  const progress = value === null ? { receipts: [] } : parseOrThrow(ProgressSchema, value) as unknown as RunProgress;
  if (progress.harness && (progress.harness.profileVersion !== progress.harness.profile.profileVersion || fingerprint(progress.harness.profile) !== progress.harness.sha256)) throw new SafeError({ code: 'HARNESS_SNAPSHOT_MISMATCH', category: 'configuration', retryable: false, userMessage: '运行配置校验失败，请管理员检查。' });
  return progress;
};
const taskCancelled = () => new SafeError({ code: 'TASK_CANCELLED', category: 'cancelled', retryable: false, userMessage: '后台任务已取消。' });
function freezeProgress(prior: RunProgress, next: RunProgress): RunProgress {
  const candidate = next.harness;
  if ((prior.harness && candidate && fingerprint(prior.harness) !== fingerprint(candidate)) || (candidate && (candidate.profileVersion !== candidate.profile.profileVersion || fingerprint(candidate.profile) !== candidate.sha256))) throw new SafeError({ code: 'HARNESS_SNAPSHOT_MISMATCH', category: 'configuration', retryable: false, userMessage: '不能更换已冻结的运行配置。' });
  return { ...prior, ...next, ...((prior.harness ?? candidate) ? { harness: prior.harness ?? candidate!, harnessModelTurns: Math.max(prior.harnessModelTurns ?? 0, next.harnessModelTurns ?? 0), harnessToolRequests: Math.max(prior.harnessToolRequests ?? 0, next.harnessToolRequests ?? 0) } : {}) };
}
const stale = () => new SafeError({ code: 'RUN_SUPERSEDED', category: 'cancelled', retryable: false, userMessage: '已由新消息取代。' });
type Executor = Kysely<DatabaseSchema> | Transaction<DatabaseSchema>;
async function lockRun(tx: Executor, run: RunIdentity, cancellationCleanup = false) {
  await sql`SELECT set_config('lock_timeout', '5000', true), set_config('statement_timeout', '5000', true)`.execute(tx);
  // The same lock order as ingress is the commit barrier: conversation, then run.
  const conversation = await tx.selectFrom('conversations').selectAll().where('household_id', '=', run.householdId).where('id', '=', run.conversationId).forUpdate().executeTakeFirst();
  const row = await tx.selectFrom('agent_runs').selectAll().where('household_id', '=', run.householdId).where('id', '=', run.runId).forUpdate().executeTakeFirst();
  if (run.lease) {
    const task = await tx.selectFrom('task_records').selectAll().where('id', '=', run.lease.taskRecordId).where('household_id', '=', run.householdId).forUpdate().executeTakeFirst();
    if (!task || task.target_id !== run.runId || task.status !== 'running' || task.lease_worker_id !== run.lease.workerId || task.lease_version !== run.lease.version || !task.lease_expires_at || task.lease_expires_at.getTime() <= Date.now()) throw new SafeError({ code: 'STALE_TASK_LEASE', category: 'conflict', retryable: false, userMessage: '任务已由其他执行器接管。' });
    // Only the current, unexpired lease may acknowledge cancellation; ordinary writes remain fenced.
    if (task.cancellation_requested_at && !cancellationCleanup) throw taskCancelled();
  }
  if (!conversation || !row || row.conversation_id !== conversation.id) throw stale();
  return { conversation, row };
}
function requireCurrent(locked: Awaited<ReturnType<typeof lockRun>>, run: RunIdentity) {
  if (locked.conversation.processing_version !== run.processingVersion || locked.row.processing_version !== run.processingVersion || isTerminal(locked.row.status)) throw stale();
}
async function change(tx: Transaction<DatabaseSchema>, run: RunIdentity, from: RunStatus, to: RunStatus, reason: string) {
  assertRunTransition(from, to); if (from === to) return;
  const updated = await tx.updateTable('agent_runs').set({ status: to, ...(to === 'preparing_inputs' ? { started_at: new Date() } : {}), ...(isTerminal(to) ? { finished_at: new Date() } : {}) }).where('id', '=', run.runId).where('household_id', '=', run.householdId).returning('public_version').executeTakeFirstOrThrow();
  const conversation = await tx.selectFrom('conversations').select('owner_member_id').where('household_id', '=', run.householdId).where('id', '=', run.conversationId).executeTakeFirstOrThrow();
  await appendMemberEvent(tx, { householdId: run.householdId, memberId: conversation.owner_member_id }, { eventType: 'agent_run_progress', conversationId: run.conversationId, entityVersion: updated.public_version, payload: { runId: run.runId, status: to } });
  if (isTerminal(to) && to !== 'completed' && to !== 'completed_needs_confirmation') await supersedeVisibleReply(tx, run.householdId, run.runId, to === 'superseded' ? 'newer_message' : to === 'cancelled' ? 'run_cancelled' : reason === 'VALIDATION_ERROR' || reason === 'FINAL_RESPONSE_REQUIRED' ? 'validation_failed' : 'run_failed');
  await tx.insertInto('agent_run_transitions').values({ id: v7(), household_id: run.householdId, run_id: run.runId, from_status: from, to_status: to, reason_code: reason, trigger_message_id: null, task_id: null, metadata_json: { processingVersion: run.processingVersion } }).execute();
  await sql`SELECT pg_notify('home_health_agent_run', ${run.runId})`.execute(tx);
}
export function createAgentRunStore(db: Kysely<DatabaseSchema>): AgentRunStore {
  const store: AgentRunStore = {
    async loadDietNutrition(run,context){return db.transaction().execute(async tx=>{const locked=await lockRun(tx,run);requireCurrent(locked,run);return loadDietNutrition(tx,run,context,progressOf(locked.row.progress_summary_json).nutritionContext);});},
    async saveDietNutrition(run,context,values){return db.transaction().execute(async tx=>{const locked=await lockRun(tx,run);requireCurrent(locked,run);return saveDietNutrition(tx,run,context,values,progressOf(locked.row.progress_summary_json).nutritionContext);});},
    async dietDay(run, memberRef, date) {
      await store.assertCurrent(run);
      const memberId = run.memberRefs.get(memberRef);
      if (!memberId) throw new Error('UNKNOWN_DIET_MEMBER');
      return readDietDay(db, run.householdId, memberRef, { memberId, date, timezone: run.actor.timezone });
    },
    async dailyDietContext(run,currentEventIds){await store.assertCurrent(run);return readDailyDietContext(db,{householdId:run.householdId,currentEventIds,memberRefs:Object.fromEntries(run.memberRefs)});},
    async recordModelOutput(run, output, turn) {
      await db.transaction().execute(async tx => {
        const locked = await lockRun(tx, run); requireCurrent(locked, run);
        let modelCallId = run.progress.modelCallId;
        const envelope = output && typeof output === 'object' ? output as Record<string, unknown> : {};
        if (!modelCallId) {
          // Direct in-process ModelEngine implementations are local programmable adapters.
          const providerId = v7(); modelCallId = v7();
          await tx.insertInto('provider_calls').values({ id: providerId, household_id: run.householdId, run_id: run.runId, task_id: run.lease?.taskRecordId ?? null, provider_type: 'model', provider_config_id: 'in-process-engine/v1', service_name: 'in-process-engine', purpose: run.status === 'composing_response' ? 'compose_final_response' : 'decide_next_step', attempt_no: 1, finished_at: new Date(), duration_ms: null, input_tokens: null, output_tokens: null, usage_json: null, estimated_cost: null, currency: null, status: 'succeeded', http_status: null, error_category: null, request_audit_ref: null, response_audit_ref: null }).execute();
          await tx.insertInto('model_calls').values({ id: modelCallId, household_id: run.householdId, provider_call_id: providerId, run_id: run.runId, model_config_version: 'model-turn/v1', context_budget: 262144, input_tokens: null, output_tokens: null, turn_no: turn, output_type: typeof envelope.kind === 'string' ? envelope.kind : 'invalid', finish_reason: 'completed' }).execute();
          run.progress.modelCallId = modelCallId;
        }
        if (!Array.isArray(envelope.proposals)) return;
        for (const raw of envelope.proposals.slice(0, 128)) {
          let resolved; let valid = true;
          try { resolved = parseOrThrow(ActionProposalSchema, resolveReferences(parseOrThrow(ActionProposalSchema, raw), run)); } catch { valid = false; }
          const key = fingerprint({ householdId: run.householdId, runId: run.runId, proposal: resolved ?? raw });
          const action = raw && typeof raw === 'object' && 'action' in raw && typeof raw.action === 'string' ? raw.action.slice(0, 128) : 'invalid';
          const existing = await tx.selectFrom('action_proposals').selectAll().where('household_id', '=', run.householdId).where('idempotency_scope', '=', 'run_action').where('idempotency_key', '=', key).forUpdate().executeTakeFirst();
          if (existing) {
            const stored = existing.arguments_json as Record<string, unknown>;
            if (existing.run_id !== run.runId || existing.operator_member_id !== run.actor.operatorMemberId || existing.action_type !== action || fingerprint(stored.resolvedProposal ?? stored.proposal) !== fingerprint(resolved ?? raw)) throw new SafeError({ code: 'PROPOSAL_IDEMPOTENCY_CONFLICT', category: 'conflict', retryable: false, userMessage: '操作建议与已有记录不一致。' });
            // The first model call remains the FK owner; retain every replay's call link in the audit payload.
            const priorCallIds = Array.isArray(stored.modelCallIds) ? stored.modelCallIds.filter((id): id is string => typeof id === 'string') : [existing.model_call_id];
            await tx.updateTable('action_proposals').set({ arguments_json: json({ ...stored, modelCallIds: [...new Set([...priorCallIds, modelCallId])] }) }).where('id', '=', existing.id).where('household_id', '=', run.householdId).execute();
          } else {
            await tx.insertInto('action_proposals').values({ id: v7(), household_id: run.householdId, run_id: run.runId, model_call_id: modelCallId, action_type: action, schema_version: 1, arguments_json: json({ proposal: raw, ...(resolved ? { resolvedProposal: resolved } : {}), modelCallIds: [modelCallId] }), operator_member_id: run.actor.operatorMemberId, idempotency_scope: 'run_action', idempotency_key: key, validation_status: valid ? 'pending' : 'rejected', requires_confirmation: false, error_category: valid ? null : 'protocol' }).execute();
          }
        }
      });
    },
    async rejectActions(run, code) {
      await db.transaction().execute(async tx => { const locked = await lockRun(tx, run); requireCurrent(locked, run); await tx.updateTable('action_proposals').set({ validation_status: 'rejected', error_category: code }).where('household_id', '=', run.householdId).where('run_id', '=', run.runId).where('validation_status', '=', 'pending').execute(); });
    },
    async actionStarted(run, command) {
      return db.transaction().execute(async tx => {
        const locked = await lockRun(tx, run); requireCurrent(locked, run);
        const proposal = await tx.selectFrom('action_proposals').selectAll().where('household_id', '=', run.householdId).where('run_id', '=', run.runId).where('idempotency_key', '=', command.idempotencyKey).orderBy('created_at', 'desc').forUpdate().executeTakeFirstOrThrow();
        await tx.updateTable('action_proposals').set({ validation_status: 'valid', error_category: null }).where('id', '=', proposal.id).execute();
        const previous = await tx.selectFrom('action_executions').select(['id', 'status', 'attempt_no']).where('action_proposal_id', '=', proposal.id).orderBy('attempt_no', 'desc').execute();
        const succeeded = previous.find(row => row.status === 'succeeded' || row.status === 'waiting_confirmation'); if (succeeded) return succeeded.id;
        const id = v7(); await tx.insertInto('action_executions').values({ id, household_id: run.householdId, action_proposal_id: proposal.id, attempt_no: (previous[0]?.attempt_no ?? 0) + 1, status: 'running', business_record_type: null, business_record_id: null, transaction_ref: null, external_reconciliation_ref: null, finished_at: null, error_category: null }).execute(); return id;
      });
    },
    async actionFinished(run, id, receipt) {
      await db.transaction().execute(async tx => { const locked = await lockRun(tx, run); requireCurrent(locked, run); await finishAction(tx, run, id, receipt); });
    },
    async toolStarted(run, request, reused) {
      return db.transaction().execute(async tx => {
        const locked = await lockRun(tx, run); requireCurrent(locked, run); const id = v7();
        await tx.insertInto('tool_calls').values({ id, household_id: run.householdId, run_id: run.runId, tool_name: request.tool, tool_version: request.toolVersion, input_schema_version: 1, arguments_json: json({ request: request.arguments, resolved: resolveReferences(request.arguments, run) }), result_schema_version: null, result_json: null, period_start: null, period_end: null, freshness_json: { reused }, source_ids_json: sql`'[]'::jsonb`, status: 'running', error_category: null }).execute();
        await tx.insertInto('source_items').values({id,household_id:run.householdId,source_kind:'tool_result',message_id:null,attachment_id:null,attachment_derivative_id:null,tool_call_id:id,audit_event_id:null,location_json:null}).execute();
        const progress = progressOf(locked.row.progress_summary_json); progress.toolAttempts = Math.max(progress.toolAttempts ?? 0, run.progress.toolAttempts ?? 0);
        await tx.updateTable('agent_runs').set({ progress_summary_json: json(progress) }).where('id', '=', run.runId).execute(); return id;
      });
    },
    async toolFinished(run, id, result, reused) {
      const sourceIds = result.evidenceRefs.map(ref => run.evidenceRefs.get(ref)).filter((sourceId): sourceId is string => !!sourceId&&sourceId!==id);
      await db.updateTable('tool_calls').set({ result_schema_version: 1, result_json: json(result), freshness_json: { retrievedAt: result.retrievedAt, validUntil: result.validUntil ?? null, reused }, source_ids_json: sql`${JSON.stringify(sourceIds)}::jsonb`, status: result.status === 'succeeded' ? 'succeeded' : result.status === 'cancelled' ? 'cancelled' : result.status === 'stale' ? 'superseded' : 'failed', error_category: 'error' in result ? result.error?.category ?? null : null }).where('household_id', '=', run.householdId).where('run_id', '=', run.runId).where('id', '=', id).where('status', '=', 'running').execute();
    },
    previousScaleReading: run => previousScaleReading(db,run),
    async load(householdId, runId) {
      const row = await db.selectFrom('agent_runs').selectAll().where('household_id', '=', householdId).where('id', '=', runId).executeTakeFirstOrThrow();
      const message = await db.selectFrom('messages').selectAll().where('household_id', '=', householdId).where('id', '=', row.trigger_message_id).executeTakeFirstOrThrow();
      const actor = await db.selectFrom('members').selectAll().where('household_id', '=', householdId).where('id', '=', message.operator_member_id!).where('status', '=', 'active').executeTakeFirstOrThrow();
      const conversation = await db.selectFrom('conversations').selectAll().where('household_id', '=', householdId).where('id', '=', row.conversation_id).executeTakeFirstOrThrow();
      const household = await db.selectFrom('households').select('default_timezone').where('id', '=', householdId).executeTakeFirstOrThrow();
      if (message.role !== 'user' || conversation.owner_member_id !== actor.id) throw stale();
      const reply = await db.selectFrom('reply_streams').select('id').where('household_id', '=', householdId).where('run_id', '=', runId).executeTakeFirst();
      return { replyPublished: !!reply, householdId, runId, conversationId: row.conversation_id, triggerMessageId: row.trigger_message_id, processingVersion: row.processing_version, status: row.status, actor: { householdId, operatorMemberId: actor.id, role: actor.role, timezone: household.default_timezone }, progress: progressOf(row.progress_summary_json) };
    },
    async assertCurrent(run) {
      if (run.lease) {
        const task = await db.selectFrom('task_records').select(['id', 'cancellation_requested_at']).where('id', '=', run.lease.taskRecordId).where('household_id', '=', run.householdId).where('target_id', '=', run.runId).where('lease_worker_id', '=', run.lease.workerId).where('lease_version', '=', run.lease.version).where('status', '=', 'running').where('lease_expires_at', '>', new Date()).executeTakeFirst();
        if (!task) throw new SafeError({ code: 'STALE_TASK_LEASE', category: 'conflict', retryable: false, userMessage: '任务已由其他执行器接管。' });
        if (task.cancellation_requested_at) throw taskCancelled();
      }
      const row = await db.selectFrom('agent_runs as r').innerJoin('conversations as c', 'c.id', 'r.conversation_id').select(['r.status', 'r.processing_version as run_version', 'c.processing_version']).where('r.household_id', '=', run.householdId).where('r.id', '=', run.runId).where('c.id', '=', run.conversationId).executeTakeFirst();
      if (!row || row.run_version !== run.processingVersion || row.processing_version !== run.processingVersion || isTerminal(row.status)) throw stale();
    },
    async transition(run, status, reason) {
      return db.transaction().execute(async tx => {
        const locked = await lockRun(tx, run, status === 'cancelled');
        if (isTerminal(locked.row.status)) { if (locked.row.status === status || locked.row.status === 'superseded') return locked.row.status; assertRunTransition(locked.row.status, status); }
        if (!isTerminal(status)) requireCurrent(locked, run);
        // A terminal error before publication still needs a durable, non-factual reply.
        // The conversation/run locks and terminal guard make this idempotent and fence old runs.
        if (status === 'failed_terminal' && locked.conversation.processing_version === run.processingVersion && locked.row.processing_version === run.processingVersion) {
          const published = await tx.selectFrom('reply_streams').select('id').where('household_id', '=', run.householdId).where('run_id', '=', run.runId).executeTakeFirst();
          if (!published) {
            await tx.insertInto('messages').values({ id: v7(), household_id: run.householdId, conversation_id: run.conversationId, sequence_no: locked.conversation.next_sequence, role: 'assistant', operator_member_id: null, content_type: 'text', original_text: '消息已保存，但本次处理未完成。请稍后查看或继续询问。', reply_to_message_id: locked.row.trigger_message_id, assistant_status: 'failed', assistant_visible: true, submitted_via_session_id: null, client_message_key: null }).execute();
            await tx.updateTable('conversations').set({ next_sequence: (BigInt(locked.conversation.next_sequence) + 1n).toString(), last_message_at: new Date() }).where('household_id', '=', run.householdId).where('id', '=', run.conversationId).execute();
          }
        }
        await change(tx, run, locked.row.status, status, reason); return status;
      });
    },
    async changePersonalAlias(run) {
      return db.transaction().execute(async tx => {
        const locked = await lockRun(tx,run);
        requireCurrent(locked,run);
        return changePersonalAlias(tx,run,locked.conversation.owner_member_id,locked.row.trigger_message_id);
      });
    },
    async inputs(run) {
      return db.transaction().execute(async tx => {
        const locked = await lockRun(tx, run); requireCurrent(locked, run);
        const trigger = await tx.selectFrom('messages').select('sequence_no').where('household_id', '=', run.householdId).where('id', '=', run.triggerMessageId).executeTakeFirstOrThrow();
        const summaryEnabled=run.progress.harness?.profile.context.sections.some(section=>section.name==='conversationSummary')===true;
        let previousConversationSummary:ConversationSummary|undefined, coveredSequence:string|undefined, historyIncomplete=false;
        if(summaryEnabled){
          const previous=await tx.selectFrom('agent_runs').select('progress_summary_json').where('household_id','=',run.householdId).where('conversation_id','=',run.conversationId).where('processing_version','<',run.processingVersion).where('status','in',['completed','completed_needs_confirmation']).where(sql<boolean>`progress_summary_json->'conversationSummary' IS NOT NULL`).orderBy('processing_version','desc').limit(1).executeTakeFirst();
          if(previous){
            try{
              const raw=previous.progress_summary_json as Record<string,unknown>;
              const summary=parseOrThrow(ConversationSummarySchema,raw.conversationSummary);
              const summaryBudget=run.progress.harness!.profile.context.sections.find(section=>section.name==='conversationSummary')!.maxTokens;
              if(Buffer.byteLength(summary.text)>6000||Buffer.byteLength(JSON.stringify([{text:summary.text,incomplete:summary.incomplete}]))>summaryBudget)throw new Error('SUMMARY_TOO_LARGE');
              const anchor=await tx.selectFrom('messages').select('sequence_no').where('household_id','=',run.householdId).where('conversation_id','=',run.conversationId).where('id','=',summary.coveredThroughMessageId).where('sequence_no','<',trigger.sequence_no).executeTakeFirst();
              if(anchor){previousConversationSummary=summary;coveredSequence=anchor.sequence_no;}else historyIncomplete=true;
            }catch{historyIncomplete=true;}
          }
        }
        let historyQuery=tx.selectFrom('messages').selectAll().where('household_id', '=', run.householdId).where('conversation_id', '=', run.conversationId).where('sequence_no', '<=', trigger.sequence_no).where(eb=>eb.or([eb('role','=','user'),eb.and([eb('role','=','assistant'),eb('assistant_status','=','complete'),eb('assistant_visible','=',true)])]));
        // A scale reading is already an effective health event. Retrieve it by subject, never as new dictation.
        historyQuery = historyQuery.where(eb => eb.or([
          eb('submitted_via_session_id', 'is not', null), eb('client_message_key', 'is', null),
          eb('client_message_key', 'not like', SCALE_MESSAGE_PREFIX + '%'),
        ]));
        if(coveredSequence)historyQuery=historyQuery.where('sequence_no','>',coveredSequence);
        const historyLimit=summaryEnabled?200:50;
        const historyRows=await historyQuery.orderBy('sequence_no','desc').limit(historyLimit+1).execute();
        historyIncomplete ||= historyRows.length>historyLimit;
        const rows=historyRows.slice(0,historyLimit);
        const messages: {createdAt?:string;id:string;sourceId:string;text:string;role:'user'|'assistant';parentMessageId?:string}[] = [];
        const orderedRows=rows.reverse();
        const historicalRows=orderedRows.filter(message=>message.role==='user'&&message.id!==run.triggerMessageId);
        const historicalAttachments=historicalRows.length?await tx.selectFrom('attachments').select(['id','message_id']).where('household_id','=',run.householdId).where('message_id','in',historicalRows.map(message=>message.id)).execute():[];
        const attachmentParents=historicalRows.filter(message=>historicalAttachments.some(attachment=>attachment.message_id===message.id));
        const selectedParents=attachmentParents.slice(-4);
        if(attachmentParents.length>selectedParents.length)historyIncomplete=true;
        const historicalDerivatives=new Map<string,typeof messages>();
        let remainingAttachmentCharacters=32000;
        for(const parent of [...selectedParents].reverse()){
          const ids=historicalAttachments.filter(attachment=>attachment.message_id===parent.id).map(attachment=>attachment.id);
          const derivatives=await tx.selectFrom('attachment_derivatives as d').leftJoin('source_items as s',join=>join.onRef('s.attachment_derivative_id','=','d.id').on('s.household_id','=',run.householdId)).select(['d.id','s.id as source_id',sql<string>`left(d.text_content,16001)`.as('text_content')]).where('d.household_id','=',run.householdId).where('d.attachment_id','in',ids).where('d.status','=','completed').where('d.text_content','is not',null).orderBy('d.attachment_id').orderBy('d.part_no').limit(9).execute();
          if(!derivatives.length||derivatives.length>8)historyIncomplete=true;
          const included:typeof messages=[];
          for(const derivative of derivatives.slice(0,8)){
            if(!derivative.source_id||derivative.text_content.length>16000||derivative.text_content.length>remainingAttachmentCharacters){historyIncomplete=true;continue;}
            remainingAttachmentCharacters-=derivative.text_content.length;
            included.push({id:derivative.id,sourceId:derivative.source_id,text:derivative.text_content,role:'user',parentMessageId:parent.id,createdAt:parent.created_at.toISOString()});
          }
          historicalDerivatives.set(parent.id,included);
        }
        for (const [ordinal, message] of orderedRows.entries()) {
          let source = await tx.selectFrom('source_items').select('id').where('household_id', '=', run.householdId).where('message_id', '=', message.id).where('source_kind', '=', 'message').executeTakeFirst();
          if (!source) { source = { id: v7() }; await tx.insertInto('source_items').values({ id: source.id, household_id: run.householdId, source_kind: 'message', message_id: message.id, attachment_id: null, attachment_derivative_id: null, tool_call_id: null, audit_event_id: null, location_json: null }).execute(); }
          const included = await tx.selectFrom('agent_run_messages').select('id').where('run_id', '=', run.runId).where('message_id', '=', message.id).executeTakeFirst();
          if (!included) await tx.insertInto('agent_run_messages').values({ id: v7(), household_id: run.householdId, run_id: run.runId, message_id: message.id, usage_role: 'merged', ordinal: ordinal + 1 }).execute();
          messages.push({ createdAt: message.created_at.toISOString(), id: message.id, sourceId: source.id, text: message.original_text ?? '', role: message.role as 'user' | 'assistant' });
          messages.push(...(historicalDerivatives.get(message.id)??[]));
        }
        const triggerAttachments=await tx.selectFrom('attachments').select('id').where('household_id','=',run.householdId).where('message_id','=',run.triggerMessageId).orderBy('id').execute();
        if(triggerAttachments.length){const ids=triggerAttachments.map(row=>row.id),active=await tx.selectFrom('task_records').select('id').where('household_id','=',run.householdId).where('target_type','=','attachment').where('target_id','in',ids).where('status','in',['pending_publish','publishing','queued','running','waiting_retry']).executeTakeFirst();if(active)throw new SafeError({code:'ATTACHMENT_PROCESSING_PENDING',category:'provider',retryable:true,userMessage:'附件仍在处理中，请稍后重试。'});const derivatives=await tx.selectFrom('attachment_derivatives as d').innerJoin('source_items as s','s.attachment_derivative_id','d.id').select(['d.id','d.text_content','s.id as source_id']).where('d.household_id','=',run.householdId).where('d.attachment_id','in',ids).where('d.status','=','completed').where('d.text_content','is not',null).orderBy('d.attachment_id').orderBy('d.part_no').execute();for(const derivative of derivatives)messages.push({id:derivative.id,sourceId:derivative.source_id,text:derivative.text_content!,role:'user' as const,parentMessageId:run.triggerMessageId,createdAt:orderedRows.find(message=>message.id===run.triggerMessageId)!.created_at.toISOString()});}
        const members = await readFamilyRoster(tx,run.householdId,run.actor.operatorMemberId);
        const pending = await tx.selectFrom('confirmation_requests').selectAll().where('household_id', '=', run.householdId).where('conversation_id', '=', run.conversationId).where('operator_member_id', '=', run.actor.operatorMemberId).where('status', '=', 'pending').orderBy('id').limit(32).execute();
        const confirmations = pending.filter(row => !row.expires_at || row.expires_at > new Date()).map(row => {
          const snapshot = row.display_snapshot_json as { proposal?: unknown }; const proposal = parseOrThrow(ActionProposalSchema, snapshot.proposal);
          return { id: row.id, action: proposal.action, payload: json(proposal.payload) };
        });
        const previous = await tx.selectFrom('agent_runs').select('progress_summary_json').where('household_id', '=', run.householdId).where('conversation_id', '=', run.conversationId).where('processing_version', '<', run.processingVersion).where('status', '=', 'superseded').orderBy('processing_version', 'desc').limit(10).execute();
        const previousRunReceipts = previous.flatMap(row => progressOf(row.progress_summary_json).receipts).slice(0, 128);
        const previousRunBindings = Object.assign({}, ...previous.map(row => progressOf(row.progress_summary_json).objectBindings ?? {})) as Record<string, string>;
        const currentMessage=messages.find(message=>message.id===run.triggerMessageId);
        const priorTexts=messages.filter(message=>message.role==='user'&&!message.parentMessageId&&message.id!==run.triggerMessageId).map(message=>message.text);
        const selected=run.progress.harness?.profile.skills?.familyUpdates?.enabled===false?undefined:selectFamilyUpdates(currentMessage?.text??'',priorTexts,members.flatMap(m=>[m.label,...(m.aliases??[])]));
        const familyActivity=selected&&currentMessage?.createdAt?await readFamilyActivity(tx,run.householdId,members.map(member=>member.id),currentMessage.createdAt,run.actor.timezone):undefined;
        return { ...(historyIncomplete?{historyIncomplete}:{}), ...(summaryEnabled?{historyIncomplete,...(previousConversationSummary?{previousConversationSummary}:{})}:{}), ...(familyActivity?{familyActivity}:{}), timezone: run.actor.timezone, messages, members, confirmations, previousRunReceipts, previousRunBindings };
      });
    },
    async saveProgress(run, progress) {
      await db.transaction().execute(async tx => { const locked = await lockRun(tx, run); requireCurrent(locked, run); const prior = progressOf(locked.row.progress_summary_json); const objectBindings = { ...prior.objectBindings, ...progress.objectBindings }, confirmationBindings = { ...prior.confirmationBindings, ...progress.confirmationBindings }; const receipts = [...new Map([...prior.receipts, ...progress.receipts].map(item => [item.receiptRef, item])).values()]; await tx.updateTable('agent_runs').set({ progress_summary_json: json(parseOrThrow(ProgressSchema, freezeProgress(prior, { ...progress, receipts, objectBindings, confirmationBindings }))) }).where('id', '=', run.runId).execute(); });
    },
    async publishValidatedReply(run, response) {
      return db.transaction().execute(async tx => {
        const locked = await lockRun(tx, run); requireCurrent(locked, run);
        if (locked.row.status !== 'composing_response') throw new SafeError({ code: 'RUN_REPLY_STATE_INVALID', category: 'conflict', retryable: false, userMessage: '回复尚未进入可发布状态。' });
        const existing = await tx.selectFrom('reply_streams').selectAll().where('household_id', '=', run.householdId).where('run_id', '=', run.runId).forUpdate().executeTakeFirst();
        const renderedTextSha256 = createHash('sha256').update(response.message.text).digest('hex');
        if (existing) {
          if (existing.rendered_text_sha256 !== renderedTextSha256) throw new SafeError({ code: 'STATE_CONFLICT', category: 'conflict', retryable: false, userMessage: '回复内容与已发布版本不一致。' });
          return { streamId: existing.id, messageId: existing.message_id };
        }
        const streamId = v7(), messageId = v7();
        await tx.insertInto('messages').values({ id: messageId, household_id: run.householdId, conversation_id: run.conversationId, sequence_no: locked.conversation.next_sequence, role: 'assistant', operator_member_id: null, content_type: 'text', original_text: response.message.text, reply_to_message_id: locked.row.trigger_message_id, assistant_status: 'draft', assistant_visible: true, submitted_via_session_id: null, client_message_key: null }).execute();
        await tx.updateTable('conversations').set({ next_sequence: (BigInt(locked.conversation.next_sequence) + 1n).toString(), last_message_at: new Date() }).where('household_id', '=', run.householdId).where('id', '=', run.conversationId).execute();
        await tx.insertInto('reply_streams').values({ id: streamId, household_id: run.householdId, member_id: locked.conversation.owner_member_id, conversation_id: run.conversationId, run_id: run.runId, message_id: messageId, processing_version: run.processingVersion, rendered_text_sha256: renderedTextSha256, status: 'started', chunk_count: 1, completed_at: null, superseded_at: null }).execute();
        const identity = { householdId: run.householdId, memberId: locked.conversation.owner_member_id };
        await appendMemberEvent(tx, identity, { eventType: 'reply_started', conversationId: run.conversationId, entityVersion: '1', payload: { runId: run.runId, streamId } });
        await appendMemberEvent(tx, identity, { eventType: 'reply_chunk', conversationId: run.conversationId, entityVersion: '2', payload: { runId: run.runId, streamId, chunkIndex: 0, text: response.message.text } });
        return { streamId, messageId };
      });
    },
    async saveResponse(run, response, progress, status) {
      return db.transaction().execute(async tx => {
        const locked = await lockRun(tx, run); requireCurrent(locked, run); assertRunTransition(locked.row.status, status);
        const stream = await tx.selectFrom('reply_streams').selectAll().where('household_id', '=', run.householdId).where('run_id', '=', run.runId).forUpdate().executeTakeFirst();
        const id = stream?.message_id ?? v7();
        if (stream) {
          if (stream.status !== 'started' || stream.processing_version !== run.processingVersion) throw stale();
          const renderedTextSha256 = createHash('sha256').update(response.message.text).digest('hex');
          if (stream.rendered_text_sha256 !== renderedTextSha256) throw new SafeError({ code: 'STATE_CONFLICT', category: 'conflict', retryable: false, userMessage: '回复内容与已发布版本不一致。' });
          const message = await tx.selectFrom('messages').select('original_text').where('household_id', '=', run.householdId).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
          if (message.original_text === null || createHash('sha256').update(message.original_text).digest('hex') !== stream.rendered_text_sha256) throw new SafeError({ code: 'STATE_CONFLICT', category: 'conflict', retryable: false, userMessage: '已发布回复内容已发生变化。' });
          await tx.updateTable('messages').set({ assistant_status: 'complete', assistant_visible: true }).where('household_id', '=', run.householdId).where('id', '=', id).where('assistant_status', '=', 'draft').executeTakeFirstOrThrow();
          await tx.updateTable('reply_streams').set({ status: 'completed', completed_at: new Date() }).where('household_id', '=', run.householdId).where('id', '=', stream.id).where('status', '=', 'started').executeTakeFirstOrThrow();
          await appendMemberEvent(tx, { householdId: run.householdId, memberId: stream.member_id }, { eventType: 'reply_completed', conversationId: run.conversationId, entityVersion: (stream.chunk_count + 2).toString(), payload: { runId: run.runId, streamId: stream.id, messageId: id, textSha256: stream.rendered_text_sha256, text: message.original_text, cards: [], assistantState: 'complete' } });
        } else {
          await tx.insertInto('messages').values({ id, household_id: run.householdId, conversation_id: run.conversationId, sequence_no: locked.conversation.next_sequence, role: 'assistant', operator_member_id: null, content_type: 'text', original_text: response.message.text, reply_to_message_id: locked.row.trigger_message_id, assistant_status: 'complete', assistant_visible: false, submitted_via_session_id: null, client_message_key: null }).execute();
          await tx.updateTable('conversations').set({ next_sequence: (BigInt(locked.conversation.next_sequence) + 1n).toString(), last_message_at: new Date() }).where('id', '=', run.conversationId).execute();
        }
        await tx.updateTable('agent_runs').set({ progress_summary_json: json(parseOrThrow(ProgressSchema, freezeProgress(progressOf(locked.row.progress_summary_json), { ...progress, finalResponse: response }))) }).where('id', '=', run.runId).execute();
        await change(tx, run, locked.row.status, status, progress.fallback_template_used ? 'fallback_reply_saved' : 'reply_saved'); return id;
      });
    },
    services(run) {
      return { directRecording: true, newId: v7, now: () => new Date(), unitOfWork: async work => db.transaction().execute(async tx => {
        const locked = await lockRun(tx, run); requireCurrent(locked, run);
        const value = await work(createRepositories(tx));
        // Read the version immediately before commit while ingress remains blocked on this conversation lock.
        const final = await lockRun(tx, run); requireCurrent(final, run);
        const receipt = parseOrThrow(ExecutionReceiptSchema, value);
        if (run.actionExecutionId) await finishAction(tx, run, run.actionExecutionId, receipt);
        const key = fingerprint(receipt.receiptRef).slice(0, 24);
        const projected = { ...receipt, receiptRef: `receipt-${key}`, ...(receipt.result ? { result: { ...receipt.result, ...(receipt.result.objectRef ? { objectRef: `object-${key}` } : {}) } } : {}), ...(receipt.confirmation ? { confirmation: { ...receipt.confirmation, confirmationRef: `confirmation-${key}` } } : {}) };
        const progress = progressOf(final.row.progress_summary_json);
        if (receipt.result?.objectRef) progress.objectBindings = { ...progress.objectBindings, [`object-${key}`]: receipt.result.objectRef };
        if (receipt.confirmation) progress.confirmationBindings = { ...progress.confirmationBindings, [`confirmation-${key}`]: receipt.confirmation.confirmationRef };
        progress.receipts = [...new Map([...progress.receipts, projected].map(item => [item.receiptRef, item])).values()];
        await tx.updateTable('agent_runs').set({ progress_summary_json: json(progress) }).where('id', '=', run.runId).execute();
        return value;
      }) };
    },
  };
  return store;
}

async function finishAction(tx: Executor, run: RunIdentity, id: string, receipt: ExecutionReceipt) {
  const status = receipt.status === 'succeeded' ? 'succeeded' : receipt.status === 'needs_confirmation' ? 'waiting_confirmation' : receipt.status === 'unknown' ? 'unknown' : receipt.status === 'rejected' ? 'rejected' : 'failed';
  await tx.updateTable('action_executions').set({ status, business_record_type: receipt.action, business_record_id: receipt.result?.objectRef ?? null, finished_at: new Date(), error_category: receipt.error?.category ?? null }).where('household_id', '=', run.householdId).where('id', '=', id).where('status', '=', 'running').execute();
  if (receipt.status === 'needs_confirmation') await tx.updateTable('action_proposals').set({ requires_confirmation: true }).where('id', '=', tx.selectFrom('action_executions').select('action_proposal_id').where('id', '=', id)).execute();
}
