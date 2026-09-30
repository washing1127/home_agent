import { sql, type Kysely } from 'kysely';

export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE avatar_assets (
      id uuid PRIMARY KEY, household_id uuid NOT NULL, uploaded_by_member_id uuid NOT NULL,
      purpose text NOT NULL CHECK (purpose IN ('member','assistant')),
      content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'), storage_key text NOT NULL,
      media_type text NOT NULL CHECK (media_type = 'image/webp'), byte_size bigint NOT NULL CHECK (byte_size > 0),
      width integer NOT NULL CHECK (width = 512), height integer NOT NULL CHECK (height = 512),
      version integer NOT NULL DEFAULT 1 CHECK (version > 0), status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded')),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (household_id, id), UNIQUE (household_id, content_hash, purpose),
      FOREIGN KEY (household_id, uploaded_by_member_id) REFERENCES members (household_id, id) ON DELETE RESTRICT
    );
    CREATE TABLE member_avatar_settings (
      id uuid PRIMARY KEY, household_id uuid NOT NULL, member_id uuid NOT NULL, avatar_asset_id uuid,
      version integer NOT NULL DEFAULT 1 CHECK (version > 0), updated_by_member_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (household_id, member_id),
      FOREIGN KEY (household_id, member_id) REFERENCES members (household_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, updated_by_member_id) REFERENCES members (household_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, avatar_asset_id) REFERENCES avatar_assets (household_id, id) ON DELETE RESTRICT
    );
    CREATE TABLE member_ui_preferences (
      id uuid PRIMARY KEY, household_id uuid NOT NULL, member_id uuid NOT NULL, assistant_avatar_asset_id uuid,
      font_scale text NOT NULL DEFAULT 'system' CHECK (font_scale IN ('system','standard','large','extra_large')),
      version integer NOT NULL DEFAULT 1 CHECK (version > 0), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (household_id, member_id),
      FOREIGN KEY (household_id, member_id) REFERENCES members (household_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, assistant_avatar_asset_id) REFERENCES avatar_assets (household_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX avatar_assets_household_uploader_idx ON avatar_assets (household_id, uploaded_by_member_id);
    INSERT INTO member_avatar_settings (id, household_id, member_id, version, updated_by_member_id)
      SELECT gen_random_uuid(), household_id, id, 1, id FROM members;
    INSERT INTO member_ui_preferences (id, household_id, member_id, font_scale, version)
      SELECT gen_random_uuid(), household_id, id, 'system', 1 FROM members WHERE member_kind='login_capable';
  `.execute(database);
}
