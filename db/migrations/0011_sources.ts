import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE source_items (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('message','attachment','attachment_derivative','tool_result','user_confirmation','admin_operation')),
  message_id uuid,
  attachment_id uuid,
  attachment_derivative_id uuid,
  tool_call_id uuid,
  audit_event_id uuid,
  location_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE health_event_sources (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  health_event_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  usage_role text NOT NULL CHECK (usage_role IN ('original_statement','attachment_evidence','user_confirmation','correction_basis','external_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (health_event_id, source_item_id, usage_role)
);

CREATE TABLE memory_version_sources (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  memory_version_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  usage_role text NOT NULL CHECK (usage_role IN ('original_statement','attachment_evidence','user_confirmation','correction_basis','external_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (memory_version_id, source_item_id, usage_role)
);

CREATE TABLE profile_version_sources (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  profile_version_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  usage_role text NOT NULL CHECK (usage_role IN ('original_statement','attachment_evidence','user_confirmation','correction_basis','external_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (profile_version_id, source_item_id, usage_role)
);

CREATE TABLE examination_report_sources (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  report_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  usage_role text NOT NULL CHECK (usage_role IN ('original_statement','attachment_evidence','user_confirmation','correction_basis','external_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (report_id, source_item_id, usage_role)
);

CREATE TABLE examination_item_sources (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  examination_item_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  usage_role text NOT NULL CHECK (usage_role IN ('original_statement','attachment_evidence','user_confirmation','correction_basis','external_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (examination_item_id, source_item_id, usage_role)
);

CREATE TABLE family_knowledge_version_sources (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  family_knowledge_version_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  usage_role text NOT NULL CHECK (usage_role IN ('original_statement','attachment_evidence','user_confirmation','correction_basis','external_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (family_knowledge_version_id, source_item_id, usage_role)
);

CREATE TABLE reminder_sources (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  reminder_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  usage_role text NOT NULL CHECK (usage_role IN ('original_statement','attachment_evidence','user_confirmation','correction_basis','external_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (reminder_id, source_item_id, usage_role)
);

CREATE TABLE summary_sources (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  summary_id uuid NOT NULL,
  source_item_id uuid,
  health_event_id uuid,
  source_summary_id uuid,
  usage_role text NOT NULL CHECK (usage_role IN ('original_statement','attachment_evidence','user_confirmation','correction_basis','external_data','summary_basis')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);
  `.execute(database);
}
