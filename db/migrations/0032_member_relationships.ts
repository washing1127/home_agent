import { sql, type Kysely } from 'kysely';

export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE members
      ADD COLUMN sex text CHECK (sex IN ('male', 'female')),
      ADD COLUMN birth_date text CHECK (
        birth_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND birth_date::date <= (now() AT TIME ZONE 'Asia/Shanghai')::date
      );

    CREATE TABLE member_relationships (
      household_id uuid NOT NULL,
      subject_id uuid NOT NULL,
      relative_id uuid NOT NULL,
      kind text NOT NULL CHECK (kind IN ('parent','spouse')),
      CHECK (subject_id <> relative_id),
      CHECK (kind <> 'spouse' OR subject_id < relative_id),
      FOREIGN KEY (household_id, subject_id) REFERENCES members (household_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, relative_id) REFERENCES members (household_id, id) ON DELETE RESTRICT,
      PRIMARY KEY (household_id, subject_id, relative_id)
    );
    CREATE UNIQUE INDEX member_relationship_pair ON member_relationships
      (household_id, least(subject_id, relative_id), greatest(subject_id, relative_id));

    CREATE TABLE member_aliases (
      household_id uuid NOT NULL,
      speaker_id uuid NOT NULL,
      target_id uuid NOT NULL,
      alias text NOT NULL CHECK (char_length(alias) BETWEEN 1 AND 24 AND alias=btrim(alias)),
      CHECK (speaker_id <> target_id),
      FOREIGN KEY (household_id, speaker_id) REFERENCES members (household_id, id) ON DELETE RESTRICT,
      FOREIGN KEY (household_id, target_id) REFERENCES members (household_id, id) ON DELETE RESTRICT,
      PRIMARY KEY (household_id, speaker_id, target_id, alias)
    );
  `.execute(database);
}
