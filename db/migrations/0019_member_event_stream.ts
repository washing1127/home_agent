import { sql, type Kysely } from 'kysely';

/** Durable public member events. NOTIFY is deliberately only a constant wake-up hint. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE conversations
      ADD UNIQUE (household_id, owner_member_id, id);

    CREATE TABLE member_event_streams (
      household_id uuid NOT NULL,
      member_id uuid NOT NULL,
      last_event_id bigint NOT NULL DEFAULT 0 CHECK (last_event_id >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (household_id, member_id),
      FOREIGN KEY (household_id, member_id)
        REFERENCES members (household_id, id) ON DELETE RESTRICT
    );

    CREATE TABLE member_events (
      event_id bigint NOT NULL CHECK (event_id > 0),
      household_id uuid NOT NULL,
      member_id uuid NOT NULL,
      event_type text NOT NULL CHECK (event_type IN (
        'message_saved', 'agent_run_progress', 'attachment_progress',
        'reply_started', 'reply_chunk', 'reply_completed', 'reply_superseded',
        'confirmation_changed', 'memory_changed', 'reminder_changed',
        'tts_changed', 'resync_required', 'session_revoked'
      )),
      conversation_id uuid,
      entity_version text CHECK (entity_version ~ '^(0|[1-9][0-9]{0,18})$'),
      schema_version integer NOT NULL CHECK (schema_version = 1),
      payload_json jsonb NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      FOREIGN KEY (household_id, member_id)
        REFERENCES member_event_streams (household_id, member_id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, member_id, conversation_id)
        REFERENCES conversations (household_id, owner_member_id, id) ON DELETE RESTRICT,
      PRIMARY KEY (household_id, member_id, event_id)
    );

    CREATE INDEX member_events_retention_idx
      ON member_events (expires_at, event_id);
  `.execute(database);
}
