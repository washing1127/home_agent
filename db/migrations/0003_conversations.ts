import { sql, type Kysely } from 'kysely';

/** Forward-only: production data rollback requires an explicit recovery procedure. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
CREATE TABLE conversations (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  owner_member_id uuid NOT NULL,
  next_sequence bigint NOT NULL DEFAULT 1 CHECK (next_sequence > 0),
  processing_version bigint NOT NULL DEFAULT 0 CHECK (processing_version >= 0),
  last_message_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (owner_member_id)
);

CREATE TABLE messages (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  sequence_no bigint NOT NULL CHECK (sequence_no > 0),
  role text NOT NULL CHECK (role IN ('user','assistant','system_event')),
  operator_member_id uuid,
  content_type text NOT NULL CHECK (content_type IN ('text','audio','image','pdf','link','mixed')),
  original_text text,
  reply_to_message_id uuid,
  assistant_status text CHECK (assistant_status IN ('draft','complete','superseded','failed')),
  submitted_via_session_id uuid,
  client_message_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (conversation_id, sequence_no),
  UNIQUE (household_id, conversation_id, id)
);

CREATE TABLE attachment_blobs (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  content_hash text NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size >= 0),
  detected_media_type text NOT NULL,
  storage_backend text NOT NULL,
  storage_key text NOT NULL,
  storage_status text NOT NULL CHECK (storage_status IN ('pending','available','failed','missing')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id),
  UNIQUE (household_id, content_hash, byte_size),
  UNIQUE (household_id, storage_backend, storage_key)
);

CREATE TABLE attachments (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  message_id uuid,
  blob_id uuid NOT NULL,
  uploaded_by_member_id uuid NOT NULL,
  submitted_via_session_id uuid,
  client_attachment_key text,
  original_filename text NOT NULL,
  client_media_type text,
  upload_status text NOT NULL CHECK (upload_status IN ('pending','uploaded','failed')),
  error_category text,
  audio_duration_ms integer CHECK (audio_duration_ms >= 0),
  image_width integer CHECK (image_width > 0),
  image_height integer CHECK (image_height > 0),
  pdf_page_count integer CHECK (pdf_page_count > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);

CREATE TABLE attachment_derivatives (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  attachment_id uuid,
  source_message_id uuid,
  derivative_type text NOT NULL CHECK (derivative_type IN ('transcription','ocr','document','thumbnail','tts')),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  provider_call_id uuid,
  text_content text,
  blob_id uuid,
  location_json jsonb,
  quality_json jsonb,
  status text NOT NULL CHECK (status IN ('pending','running','completed','failed','superseded')),
  error_category text,
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, id)
);
  `.execute(database);
}
