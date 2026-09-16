import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE confirmation_requests (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  operator_member_id uuid NOT NULL,
  object_type text NOT NULL,
  candidate_object_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('critical_fact','ambiguous_member','ambiguous_time','conflict','reminder_creation')),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  display_snapshot_json jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','confirmed','modified','rejected','expired','superseded')),
  responded_at timestamptz,
  expires_at timestamptz,
  response_message_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE reminders (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  created_by_member_id uuid NOT NULL,
  recipient_member_id uuid NOT NULL,
  content text NOT NULL,
  timezone text NOT NULL,
  scheduled_at timestamptz,
  recurrence_schema_version integer,
  recurrence_rule_json jsonb,
  status text NOT NULL CHECK (status IN ('pending_confirmation','active','paused','cancelled','completed')),
  current_version_id uuid NOT NULL,
  next_trigger_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE reminder_versions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  reminder_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  content text NOT NULL,
  timezone text NOT NULL,
  scheduled_at timestamptz,
  recurrence_rule_json jsonb,
  recorded_by_member_id uuid NOT NULL,
  change_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (reminder_id, version_no),
  UNIQUE (household_id, reminder_id, id),
  UNIQUE (household_id, reminder_id, version_no)
);

CREATE TABLE reminder_instances (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  reminder_id uuid NOT NULL,
  reminder_version integer NOT NULL CHECK (reminder_version > 0),
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','triggered','completed','snoozed','cancelled')),
  snoozed_from_instance_id uuid,
  trigger_key text NOT NULL,
  triggered_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (reminder_id, reminder_version, scheduled_at),
  UNIQUE (household_id, trigger_key)
);

CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  device_session_id uuid NOT NULL,
  device_id uuid NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth_secret text NOT NULL,
  status text NOT NULL CHECK (status IN ('active','revoked','expired')),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (household_id, endpoint)
);

CREATE TABLE push_attempts (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  reminder_instance_id uuid NOT NULL,
  device_id uuid NOT NULL,
  push_subscription_id uuid NOT NULL,
  provider_call_id uuid,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  status text NOT NULL CHECK (status IN ('prepared','sending','accepted','failed','unknown')),
  error_category text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (reminder_instance_id, push_subscription_id, attempt_no)
);
  `.execute(database);
}
