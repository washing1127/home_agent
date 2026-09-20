import { sql, type Kysely } from 'kysely';

export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE tts_caches (
      id uuid PRIMARY KEY,
      household_id uuid NOT NULL,
      member_id uuid NOT NULL,
      conversation_id uuid NOT NULL,
      message_id uuid NOT NULL,
      final_text_sha256 text NOT NULL CHECK (final_text_sha256 ~ '^[0-9a-f]{64}$'),
      voice text NOT NULL CHECK (char_length(voice) BETWEEN 1 AND 128),
      format text NOT NULL CHECK (char_length(format) BETWEEN 1 AND 128),
      voice_config_version text NOT NULL CHECK (char_length(voice_config_version) BETWEEN 1 AND 128),
      provider_service_version text NOT NULL CHECK (char_length(provider_service_version) BETWEEN 1 AND 128),
      status text NOT NULL CHECK (status IN ('pending','completed','failed','superseded')),
      mime_type text,
      audio_data bytea,
      error_category text,
      created_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz,
      superseded_at timestamptz,
      UNIQUE (household_id, message_id, final_text_sha256, voice_config_version, provider_service_version),
      FOREIGN KEY (household_id, member_id, conversation_id)
        REFERENCES conversations (household_id, owner_member_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, conversation_id, message_id)
        REFERENCES messages (household_id, conversation_id, id) ON DELETE RESTRICT,
      CHECK ((status = 'completed') = (audio_data IS NOT NULL AND mime_type IS NOT NULL))
    );
    CREATE INDEX tts_caches_message_lookup_idx
      ON tts_caches (household_id, member_id, message_id, status, created_at DESC);
  `.execute(database);
}
