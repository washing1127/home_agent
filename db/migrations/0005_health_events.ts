import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE health_events (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  event_kind text NOT NULL CHECK (event_kind IN ('sleep','measurement','diet','exercise','symptom','daily_health','medical','plan')),
  event_schema_version integer NOT NULL CHECK (event_schema_version > 0),
  event_data_json jsonb NOT NULL,
  recorded_by_member_id uuid NOT NULL,
  occurred_start_at timestamptz,
  occurred_end_at timestamptz,
  time_precision text NOT NULL CHECK (time_precision IN ('year','month','day','instant','range','unknown')),
  original_time_expression text,
  timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  event_state text NOT NULL CHECK (event_state IN ('planned','ongoing','occurred','cancelled')),
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  statement_kind text NOT NULL CHECK (statement_kind IN ('self_report','family_report','document_extract','external_data')),
  current_revision_no integer NOT NULL CHECK (current_revision_no > 0),
  superseded_by_event_id uuid,
  normalized_text text NOT NULL DEFAULT '',
  keywords text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE health_event_revisions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  health_event_id uuid NOT NULL,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  old_state_json jsonb,
  snapshot_json jsonb NOT NULL,
  change_reason text NOT NULL,
  operator_member_id uuid NOT NULL,
  source_item_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (health_event_id, revision_no)
);

CREATE TABLE health_event_members (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  health_event_id uuid NOT NULL,
  member_id uuid NOT NULL,
  relation_kind text NOT NULL CHECK (relation_kind IN ('subject','participant','observed_subject')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (health_event_id, member_id),
  UNIQUE (household_id, health_event_id, member_id)
);

CREATE TABLE health_event_member_details (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  health_event_id uuid NOT NULL,
  member_id uuid NOT NULL,
  detail_schema_version integer NOT NULL CHECK (detail_schema_version > 0),
  detail_json jsonb NOT NULL,
  occurred_start_at timestamptz,
  occurred_end_at timestamptz,
  time_precision text NOT NULL CHECK (time_precision IN ('year','month','day','instant','range','unknown')),
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  current_revision_no integer NOT NULL CHECK (current_revision_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (health_event_id, member_id)
);

CREATE TABLE health_event_relations (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  from_event_id uuid NOT NULL,
  to_event_id uuid NOT NULL,
  relation_kind text NOT NULL CHECK (relation_kind IN ('member_detail_of','realizes_plan','corrects','possibly_related_to','follow_up_of')),
  created_by_member_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (from_event_id, to_event_id, relation_kind)
);
  `.execute(database);
}
