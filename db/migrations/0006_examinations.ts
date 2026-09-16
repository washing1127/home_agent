import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE examination_reports (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  member_id uuid NOT NULL,
  report_date timestamptz NOT NULL,
  institution text,
  report_type text NOT NULL,
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  current_version_id uuid NOT NULL,
  primary_attachment_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (household_id, member_id, id)
);

CREATE TABLE examination_report_versions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  report_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  content_json jsonb NOT NULL,
  recorded_by_member_id uuid NOT NULL,
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  change_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (report_id, version_no),
  UNIQUE (household_id, report_id, id)
);

CREATE TABLE examination_items (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  report_id uuid NOT NULL,
  member_id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  original_item_name text NOT NULL,
  normalized_item_code text,
  original_result_text text NOT NULL,
  numeric_result numeric,
  categorical_result text,
  original_unit text,
  normalized_unit text,
  reference_low numeric,
  reference_high numeric,
  reference_text text,
  abnormal_flag text,
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  location_json jsonb,
  current_revision_no integer NOT NULL CHECK (current_revision_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE examination_item_revisions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  examination_item_id uuid NOT NULL,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  snapshot_json jsonb NOT NULL,
  operator_member_id uuid NOT NULL,
  change_reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (examination_item_id, revision_no)
);

CREATE TABLE nutrition_estimates (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  health_event_id uuid NOT NULL,
  provider_call_id uuid,
  version_no integer NOT NULL CHECK (version_no > 0),
  estimated_at timestamptz NOT NULL,
  confidence_description text NOT NULL,
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  supersedes_estimate_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (health_event_id, version_no)
);

CREATE TABLE nutrition_items (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  nutrition_estimate_id uuid NOT NULL,
  food_name text NOT NULL,
  matched_food_code text,
  schema_version integer NOT NULL CHECK (schema_version > 0),
  standard_portion_json jsonb NOT NULL,
  actual_intake_json jsonb NOT NULL,
  nutrients_json jsonb NOT NULL,
  unit text,
  source_item_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);
  `.execute(database);
}
