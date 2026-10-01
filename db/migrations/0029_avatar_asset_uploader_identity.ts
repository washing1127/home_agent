import { sql, type Kysely } from 'kysely';

export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE avatar_assets
      DROP CONSTRAINT avatar_assets_household_id_content_hash_purpose_key;
    ALTER TABLE avatar_assets
      ADD CONSTRAINT avatar_assets_household_uploader_hash_purpose_key
      UNIQUE (household_id, uploaded_by_member_id, content_hash, purpose);
  `.execute(database);
}
