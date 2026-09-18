import { sql,type Kysely } from 'kysely';
export async function up(database:Kysely<unknown>){await sql`
CREATE TABLE attachment_processing_plans (
 id uuid PRIMARY KEY,
 household_id uuid NOT NULL REFERENCES households(id),
 attachment_id uuid NOT NULL,
 processing_version integer NOT NULL CHECK (processing_version>0),
 plan_version integer NOT NULL CHECK (plan_version>0),
 fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
 kind text NOT NULL CHECK (kind IN ('audio','image','pdf')),
 part_count integer NOT NULL CHECK (part_count>0),
 plan_json jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (household_id,attachment_id) REFERENCES attachments(household_id,id),
 UNIQUE (household_id,attachment_id,processing_version,plan_version,fingerprint)
);
ALTER TABLE model_calls ALTER COLUMN run_id DROP NOT NULL;
`.execute(database);}
