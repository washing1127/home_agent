import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE processing_batches (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  start_sequence_no bigint NOT NULL,
  end_sequence_no bigint NOT NULL,
  split_reason text NOT NULL CHECK (split_reason IN ('idle_window','message_count','token_count','daily_catch_up')),
  status text NOT NULL CHECK (status IN ('pending','running','completed','failed','superseded')),
  processing_version integer NOT NULL CHECK (processing_version > 0),
  run_id uuid,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (conversation_id, start_sequence_no, end_sequence_no)
);

CREATE TABLE topics (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  normalized_title text NOT NULL,
  status text NOT NULL CHECK (status IN ('active','closed','superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE topic_members (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  member_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (topic_id, member_id)
);

CREATE TABLE message_topics (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  message_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  model_version text NOT NULL,
  confidence_description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (message_id, topic_id)
);

CREATE TABLE summaries (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  summary_kind text NOT NULL CHECK (summary_kind IN ('processing_batch','topic','member_period','run_progress')),
  conversation_id uuid,
  member_id uuid,
  processing_batch_id uuid,
  topic_id uuid,
  schema_version integer NOT NULL CHECK (schema_version > 0),
  body text NOT NULL,
  index_json jsonb NOT NULL,
  normalized_text text NOT NULL DEFAULT '',
  keywords text[] NOT NULL DEFAULT '{}',
  period_start timestamptz,
  period_end timestamptz,
  start_sequence_no bigint,
  end_sequence_no bigint,
  model_call_id uuid,
  run_id uuid,
  status text NOT NULL CHECK (status IN ('active','expired','failed')),
  generated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE summary_members (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  summary_id uuid NOT NULL,
  member_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (summary_id, member_id)
);

CREATE TABLE summary_dependencies (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  summary_id uuid NOT NULL,
  health_event_id uuid,
  health_event_revision_no integer,
  memory_version_id uuid,
  profile_version_id uuid,
  family_knowledge_version_id uuid,
  examination_report_version_id uuid,
  examination_item_id uuid,
  examination_item_revision_no integer,
  reminder_version_id uuid,
  dependency_summary_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);
  `.execute(database);
}
