import type { Kysely } from 'kysely';
import type { AuditBegin, AuditFinish, ProviderCallAuditStore } from '@home-health/application';
import type { DatabaseSchema } from './schema';
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export function createProviderCallAuditStore(db: Kysely<DatabaseSchema>): ProviderCallAuditStore {
  return {
    async begin(input: AuditBegin) {
      await db.insertInto('provider_calls').values({ id: input.callId, household_id: input.householdId, run_id: input.runId ?? null, task_id: input.taskRecordId ?? null, provider_type: input.providerType, provider_config_id: input.providerConfigId, service_name: input.serviceName, purpose: input.purpose, attempt_no: input.attemptNo, started_at: input.startedAt, finished_at: null, duration_ms: null, input_tokens: null, output_tokens: null, usage_json: null, estimated_cost: null, currency: null, status: 'running', http_status: null, error_category: null, cancellation_requested: false, request_audit_ref: null, response_audit_ref: null }).executeTakeFirstOrThrow();
      return input.callId;
    },
    async finish(callId: string, terminal: AuditFinish) {
      const inputTokens = integer(terminal.usage?.inputTokens), outputTokens = integer(terminal.usage?.outputTokens);
      const usage = terminal.usage ? { ...terminal.usage, ...(terminal.pricingVersion ? { pricingVersion: terminal.pricingVersion } : {}) } : terminal.pricingVersion ? { pricingVersion: terminal.pricingVersion } : null;
      const result = await db.updateTable('provider_calls').set({ status: terminal.status, finished_at: terminal.finishedAt, duration_ms: terminal.durationMs, input_tokens: inputTokens, output_tokens: outputTokens, usage_json: usage as Json | null, estimated_cost: terminal.estimatedCost ?? null, currency: terminal.currency ?? null, http_status: terminal.httpStatus ?? null, error_category: terminal.errorCategory ?? null, cancellation_requested: terminal.cancellationRequested, response_audit_ref: terminal.responseAuditRef ?? null }).where('id', '=', callId).where('status', '=', 'running').executeTakeFirst();
      return Number(result.numUpdatedRows) === 1;
    },
  };
}
function integer(value: unknown): number | null { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null; }
