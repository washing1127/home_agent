import { sql, type Kysely } from 'kysely';

/** A dependency references a persisted revision, never an unverified revision number. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE health_event_revisions
      ADD UNIQUE (household_id, health_event_id, revision_no);
    ALTER TABLE examination_item_revisions
      ADD UNIQUE (household_id, examination_item_id, revision_no);
    ALTER TABLE summary_dependencies
      ADD CHECK (num_nonnulls(health_event_id, health_event_revision_no) IN (0, 2)),
      ADD CHECK (num_nonnulls(examination_item_id, examination_item_revision_no) IN (0, 2)),
      ADD FOREIGN KEY (household_id, health_event_id, health_event_revision_no)
        REFERENCES health_event_revisions (household_id, health_event_id, revision_no) ON DELETE RESTRICT,
      ADD FOREIGN KEY (household_id, examination_item_id, examination_item_revision_no)
        REFERENCES examination_item_revisions (household_id, examination_item_id, revision_no) ON DELETE RESTRICT;
    CREATE INDEX summary_dependencies_event_revision_idx
      ON summary_dependencies (household_id, health_event_id, health_event_revision_no);
    CREATE INDEX summary_dependencies_item_revision_idx
      ON summary_dependencies (household_id, examination_item_id, examination_item_revision_no);
  `.execute(database);
}
