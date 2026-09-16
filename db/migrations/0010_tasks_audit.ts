import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE task_records (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  task_type text NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version > 0),
  payload_json jsonb NOT NULL,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_publish','queued','running','waiting_retry','waiting_reconciliation','succeeded','failed_terminal','cancelled','superseded')),
  boss_job_id uuid,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  error_category text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (household_id, task_type, idempotency_key)
);

CREATE TABLE idempotency_records (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  scope text NOT NULL,
  idempotency_key text NOT NULL,
  request_fingerprint text NOT NULL,
  status text NOT NULL CHECK (status IN ('processing','succeeded','failed','unknown')),
  business_record_type text,
  business_record_id uuid,
  response_summary_json jsonb,
  expires_at timestamptz,
  expiry_policy text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (household_id, scope, idempotency_key)
);

CREATE TABLE audit_events (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  operator_member_id uuid,
  system_subject text,
  operation_type text NOT NULL,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  reason text,
  source_item_id uuid,
  run_id uuid,
  before_version_id uuid,
  after_version_id uuid,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE daily_member_activity (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  member_id uuid NOT NULL,
  local_date text NOT NULL CHECK (local_date ~ '^\\d{4}-\\d{2}-\\d{2}$'),
  first_run_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (member_id, local_date)
);
  `.execute(database);
}
