import { sql, type Kysely } from 'kysely';

/** Durable fact set only after at least one safe assistant reply chunk becomes public. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE messages ADD COLUMN assistant_visible boolean NOT NULL DEFAULT false`.execute(database);
}
