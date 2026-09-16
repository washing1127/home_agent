import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE households (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  default_timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  status text NOT NULL CHECK (status IN ('active','suspended')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE members (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  member_kind text NOT NULL CHECK (member_kind IN ('login_capable','managed')),
  role text NOT NULL CHECK (role IN ('admin','member')),
  display_name text NOT NULL,
  preferred_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('active','inactive')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE member_profile_records (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  member_id uuid NOT NULL,
  field_type text NOT NULL,
  current_version_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('active','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (member_id, field_type)
);

CREATE TABLE member_profile_versions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  profile_record_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  value_json jsonb NOT NULL,
  value_type text NOT NULL,
  normalized_text text NOT NULL DEFAULT '',
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('candidate','pending_confirmation','effective','rejected','withdrawn')),
  recorded_by_member_id uuid NOT NULL,
  source_description text,
  change_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (profile_record_id, version_no),
  UNIQUE (household_id, profile_record_id, id)
);

CREATE TABLE invitations (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  member_id uuid NOT NULL,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_by_member_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (token_hash)
);

CREATE TABLE devices (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  member_id uuid NOT NULL,
  display_name text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('active','revoked')),
  revoked_at timestamptz,
  revoked_by_member_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (household_id, member_id, id)
);

CREATE TABLE device_sessions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  device_id uuid NOT NULL,
  member_id uuid NOT NULL,
  credential_hash text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by_member_id uuid,
  client_version text,
  security_metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (credential_hash)
);
  `.execute(database);
}
