import { sql, type Kysely } from 'kysely';

export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE agent_runs
      ADD CONSTRAINT agent_runs_reply_identity_unique
      UNIQUE (household_id, conversation_id, id, processing_version);
    CREATE TABLE reply_streams (
      id uuid PRIMARY KEY,
      household_id uuid NOT NULL,
      member_id uuid NOT NULL,
      conversation_id uuid NOT NULL,
      run_id uuid NOT NULL,
      message_id uuid NOT NULL,
      processing_version bigint NOT NULL CHECK (processing_version >= 0),
      rendered_text_sha256 text NOT NULL CHECK (rendered_text_sha256 ~ '^[0-9a-f]{64}$'),
      status text NOT NULL CHECK (status IN ('started','completed','superseded')),
      chunk_count integer NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz,
      superseded_at timestamptz,
      UNIQUE (household_id, run_id),
      UNIQUE (household_id, message_id),
      FOREIGN KEY (household_id, member_id, conversation_id)
        REFERENCES conversations (household_id, owner_member_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, conversation_id, run_id, processing_version)
        REFERENCES agent_runs (household_id, conversation_id, id, processing_version) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, conversation_id, message_id)
        REFERENCES messages (household_id, conversation_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX reply_streams_active_idx ON reply_streams (household_id, conversation_id, status, created_at DESC);
  `.execute(database);
}
