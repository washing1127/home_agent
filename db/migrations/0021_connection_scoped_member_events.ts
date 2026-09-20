import { sql, type Kysely } from 'kysely';

/** Keep connection-control outcomes durable without exposing them to sibling member streams. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE member_events ADD COLUMN target_connection_id uuid;

    UPDATE member_events
      SET target_connection_id = '00000000-0000-0000-0000-000000000000'
      WHERE event_type IN ('resync_required', 'session_revoked');

    ALTER TABLE member_events
      ADD CONSTRAINT member_events_connection_scope_check CHECK (
        (event_type IN ('resync_required', 'session_revoked')) = (target_connection_id IS NOT NULL)
      );

    CREATE INDEX member_events_connection_scope_idx
      ON member_events (household_id, member_id, target_connection_id, event_id);
  `.execute(database);
}
