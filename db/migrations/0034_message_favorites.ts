import { sql, type Kysely } from 'kysely';

export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE message_favorites (
      household_id uuid NOT NULL,
      member_id uuid NOT NULL,
      conversation_id uuid NOT NULL,
      message_id uuid NOT NULL,
      PRIMARY KEY (household_id, member_id, conversation_id, message_id),
      FOREIGN KEY (household_id, member_id, conversation_id)
        REFERENCES conversations (household_id, owner_member_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, conversation_id, message_id)
        REFERENCES messages (household_id, conversation_id, id) ON DELETE RESTRICT
    );
  `.execute(database);
}
