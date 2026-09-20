import { sql, type Kysely } from 'kysely';

/** Public versions track visible state, independently of processing/retry fencing. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE agent_runs ADD COLUMN public_version bigint NOT NULL DEFAULT 1 CHECK (public_version > 0);
    ALTER TABLE attachments ADD COLUMN public_version bigint NOT NULL DEFAULT 1 CHECK (public_version > 0);
    ALTER TABLE confirmation_requests ADD COLUMN public_version bigint NOT NULL DEFAULT 1 CHECK (public_version > 0);

    UPDATE agent_runs r SET public_version = GREATEST(r.processing_version, 1,
      COALESCE((SELECT max(e.entity_version::bigint) FROM member_events e
        WHERE e.household_id=r.household_id AND e.event_type='agent_run_progress'
          AND e.payload_json->>'runId'=r.id::text), 1));

    CREATE FUNCTION increment_public_version() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.public_version := OLD.public_version + 1; RETURN NEW; END $$;
    CREATE TRIGGER agent_run_public_version BEFORE UPDATE OF status ON agent_runs
      FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION increment_public_version();
    CREATE TRIGGER attachment_public_version BEFORE UPDATE OF message_id,blob_id,original_filename,upload_status ON attachments
      FOR EACH ROW WHEN ((OLD.message_id,OLD.blob_id,OLD.original_filename,OLD.upload_status)
        IS DISTINCT FROM (NEW.message_id,NEW.blob_id,NEW.original_filename,NEW.upload_status)) EXECUTE FUNCTION increment_public_version();
    CREATE TRIGGER confirmation_public_version BEFORE UPDATE OF status,display_snapshot_json ON confirmation_requests
      FOR EACH ROW WHEN ((OLD.status,OLD.display_snapshot_json) IS DISTINCT FROM (NEW.status,NEW.display_snapshot_json))
      EXECUTE FUNCTION increment_public_version();

    CREATE FUNCTION increment_attachment_processing_public_version() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP='UPDATE' THEN
        IF (OLD.status,OLD.attachment_id) IS NOT DISTINCT FROM (NEW.status,NEW.attachment_id) THEN RETURN NEW; END IF;
      END IF;
      IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND OLD.attachment_id IS DISTINCT FROM NEW.attachment_id) THEN
        UPDATE attachments SET public_version=public_version+1 WHERE household_id=OLD.household_id AND id=OLD.attachment_id;
      END IF;
      IF TG_OP<>'DELETE' THEN
        UPDATE attachments SET public_version=public_version+1 WHERE household_id=NEW.household_id AND id=NEW.attachment_id;
      END IF;
      RETURN NULL;
    END $$;
    CREATE TRIGGER attachment_processing_public_version AFTER INSERT OR DELETE OR UPDATE OF status,attachment_id ON attachment_derivatives
      FOR EACH ROW EXECUTE FUNCTION increment_attachment_processing_public_version();
  `.execute(database);
}
