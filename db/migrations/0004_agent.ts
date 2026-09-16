import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE agent_runs (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  trigger_message_id uuid NOT NULL,
  processing_version bigint NOT NULL CHECK (processing_version >= 0),
  status text NOT NULL CHECK (status IN ('queued','preparing_inputs','assembling_context','calling_model','executing_tools','validating_actions','executing_actions','composing_response','completed','completed_needs_confirmation','superseded','cancelled','failed_retryable','failed_terminal')),
  superseded_by_run_id uuid,
  started_at timestamptz,
  finished_at timestamptz,
  progress_summary_json jsonb,
  error_category text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE agent_run_messages (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  run_id uuid NOT NULL,
  message_id uuid NOT NULL,
  usage_role text NOT NULL CHECK (usage_role IN ('trigger','merged','recent_context','original_evidence')),
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (run_id, message_id, usage_role),
  UNIQUE (run_id, ordinal)
);

CREATE TABLE agent_run_transitions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  run_id uuid NOT NULL,
  from_status text,
  to_status text NOT NULL,
  reason_code text NOT NULL,
  trigger_message_id uuid,
  task_id uuid,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE provider_calls (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  run_id uuid,
  task_id uuid,
  provider_type text NOT NULL,
  provider_config_id text NOT NULL,
  service_name text NOT NULL,
  purpose text NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms integer CHECK (duration_ms >= 0),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  usage_json jsonb,
  estimated_cost numeric CHECK (estimated_cost >= 0),
  currency text,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed','cancelled','unknown')),
  http_status integer,
  error_category text,
  cancellation_requested boolean NOT NULL DEFAULT false,
  request_audit_ref text,
  response_audit_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE model_calls (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  provider_call_id uuid NOT NULL,
  run_id uuid NOT NULL,
  model_config_version text NOT NULL,
  context_budget integer NOT NULL CHECK (context_budget > 0),
  input_tokens integer,
  output_tokens integer,
  turn_no integer NOT NULL CHECK (turn_no > 0),
  output_type text,
  finish_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (provider_call_id)
);

CREATE TABLE tool_calls (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  run_id uuid NOT NULL,
  tool_name text NOT NULL,
  tool_version integer NOT NULL CHECK (tool_version > 0),
  input_schema_version integer NOT NULL CHECK (input_schema_version > 0),
  arguments_json jsonb NOT NULL,
  result_schema_version integer,
  result_json jsonb,
  period_start timestamptz,
  period_end timestamptz,
  freshness_json jsonb,
  source_ids_json jsonb,
  status text NOT NULL CHECK (status IN ('pending','running','succeeded','failed','cancelled','superseded')),
  error_category text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE action_proposals (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  run_id uuid NOT NULL,
  model_call_id uuid NOT NULL,
  action_type text NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version > 0),
  arguments_json jsonb NOT NULL,
  operator_member_id uuid NOT NULL,
  idempotency_scope text NOT NULL,
  idempotency_key text NOT NULL,
  validation_status text NOT NULL CHECK (validation_status IN ('pending','valid','rejected','superseded')),
  requires_confirmation boolean NOT NULL,
  error_category text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (household_id, idempotency_scope, idempotency_key)
);

CREATE TABLE action_executions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  action_proposal_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  status text NOT NULL CHECK (status IN ('running','succeeded','waiting_confirmation','rejected','unknown','failed')),
  business_record_type text,
  business_record_id uuid,
  transaction_ref text,
  external_reconciliation_ref text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_category text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (action_proposal_id, attempt_no)
);
  `.execute(database);
}
