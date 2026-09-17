import { sql, type Kysely } from 'kysely';
/** Forward-only task lease state. */
export async function up(database:Kysely<unknown>):Promise<void>{await sql`
ALTER TABLE task_records ADD COLUMN progress_summary_json jsonb, ADD COLUMN cancellation_requested_at timestamptz, ADD COLUMN lease_worker_id text, ADD COLUMN lease_version integer NOT NULL DEFAULT 0 CHECK (lease_version >= 0), ADD COLUMN lease_expires_at timestamptz, ADD COLUMN request_fingerprint text, ADD COLUMN result_summary_json jsonb, ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX task_records_boss_job_unique ON task_records(boss_job_id) WHERE boss_job_id IS NOT NULL;
CREATE INDEX task_records_recovery_idx ON task_records(status, lease_expires_at, scheduled_at);
CREATE TABLE task_attempts (id uuid PRIMARY KEY, household_id uuid NOT NULL, task_record_id uuid NOT NULL, attempt_no integer NOT NULL CHECK(attempt_no > 0), lease_version integer NOT NULL CHECK(lease_version > 0), worker_id text NOT NULL, status text NOT NULL CHECK(status IN ('running','succeeded','retryable_failure','terminal_failure','cancelled','superseded','stale')), started_at timestamptz NOT NULL DEFAULT now(), heartbeat_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, error_category text, UNIQUE(task_record_id, attempt_no), FOREIGN KEY(household_id,task_record_id) REFERENCES task_records(household_id,id) ON DELETE RESTRICT);
CREATE INDEX task_attempts_active_idx ON task_attempts(task_record_id,status,lease_version);
`.execute(database);}
