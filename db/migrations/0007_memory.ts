import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE memories (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  primary_member_id uuid,
  memory_type text NOT NULL,
  current_version_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('active','pending','withdrawn','rejected','superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE memory_versions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  memory_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  content_json jsonb NOT NULL,
  normalized_text text NOT NULL,
  keywords text[] NOT NULL DEFAULT '{}',
  recorded_by_member_id uuid NOT NULL,
  statement_kind text NOT NULL CHECK (statement_kind IN ('self_report','family_report','document_extract','external_data')),
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  effective_from timestamptz,
  effective_until timestamptz,
  change_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (memory_id, version_no),
  UNIQUE (household_id, memory_id, id)
);

CREATE TABLE memory_members (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  memory_id uuid NOT NULL,
  member_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (memory_id, member_id)
);

CREATE TABLE memory_suppressions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  member_id uuid,
  source_fingerprint text NOT NULL,
  memory_type text NOT NULL,
  memory_id uuid,
  action_proposal_id uuid,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE family_knowledge (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  current_version_id uuid NOT NULL,
  knowledge_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('active','pending','withdrawn','rejected','superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE family_knowledge_versions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  family_knowledge_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  content_json jsonb NOT NULL,
  normalized_text text NOT NULL,
  keywords text[] NOT NULL DEFAULT '{}',
  recorded_by_member_id uuid NOT NULL,
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  sharing_intent text NOT NULL CHECK (sharing_intent IN ('explicit_user_request','admin_operation')),
  effective_from timestamptz,
  effective_until timestamptz,
  change_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (family_knowledge_id, version_no),
  UNIQUE (household_id, family_knowledge_id, id)
);

CREATE TABLE family_knowledge_applicable_members (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  family_knowledge_id uuid NOT NULL,
  member_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (family_knowledge_id, member_id)
);
  `.execute(database);
}
