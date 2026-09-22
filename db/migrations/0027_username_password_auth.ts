import { sql, type Kysely } from 'kysely';

/** Forward-only authentication migration. Existing device sessions remain valid. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE members ADD CONSTRAINT members_id_kind_unique UNIQUE (id, member_kind);
    ALTER TABLE invitations ADD COLUMN revoked_reason text;

    CREATE TABLE member_credentials (
      id uuid PRIMARY KEY,
      household_id uuid NOT NULL,
      member_id uuid NOT NULL UNIQUE,
      member_kind text NOT NULL DEFAULT 'login_capable' CHECK (member_kind = 'login_capable'),
      normalized_username text NOT NULL UNIQUE CHECK (normalized_username ~ '^[a-z][a-z0-9._-]{2,31}$'),
      password_hash text NOT NULL,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
      failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
      locked_until timestamptz,
      auth_epoch bigint NOT NULL DEFAULT 0 CHECK (auth_epoch >= 0),
      password_updated_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (household_id, member_id),
      FOREIGN KEY (member_id, member_kind) REFERENCES members (id, member_kind) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, member_id) REFERENCES members (household_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX member_credentials_household_idx ON member_credentials (household_id);
    UPDATE invitations SET revoked_at=now(), revoked_reason='authentication_migration'
      WHERE used_at IS NULL AND revoked_at IS NULL;
  `.execute(database);
}
