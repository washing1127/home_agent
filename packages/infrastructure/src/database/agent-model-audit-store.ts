import type { Kysely } from 'kysely';
import { v7 } from 'uuid';
import type { ModelCallAudit } from '../../../application/src/agent/model-turn-engine';
import type { DatabaseSchema } from './schema';

export function createAgentModelAuditStore(db: Kysely<DatabaseSchema>): ModelCallAudit {
  return {
    async begin(run, providerCallId, turn) {
      const id = v7();
      await db.insertInto('model_calls').values({ id, household_id: run.householdId, provider_call_id: providerCallId, run_id: run.runId, model_config_version: run.progress.harness?.profileVersion ?? 'model-turn/v1', context_budget: run.progress.harness?.profile.limits.maxInputTokens ?? 262_144, input_tokens: null, output_tokens: null, turn_no: turn, output_type: null, finish_reason: null }).execute();
      return id;
    },
    async finish(run, id, outputType, reason) {
      await db.updateTable('model_calls').set({ output_type: outputType, finish_reason: reason }).where('household_id', '=', run.householdId).where('id', '=', id).where('run_id', '=', run.runId).execute();
    },
  };
}
