import { sql, type Kysely } from 'kysely';

export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE push_attempts ADD COLUMN provider_request_id text`.execute(database);
  await sql`ALTER TABLE push_attempts ADD CONSTRAINT push_attempts_provider_request_id_length CHECK (provider_request_id IS NULL OR char_length(provider_request_id) BETWEEN 1 AND 512)`.execute(database);
}

export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE push_attempts DROP CONSTRAINT push_attempts_provider_request_id_length`.execute(database);
  await sql`ALTER TABLE push_attempts DROP COLUMN provider_request_id`.execute(database);
}
