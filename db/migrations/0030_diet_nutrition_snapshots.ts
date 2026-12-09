import {sql,type Kysely} from 'kysely';

/** Derived nutrition snapshots are immutable; health-event versions control reuse. */
export async function up(database:Kysely<unknown>):Promise<void>{
 await sql`
  CREATE TABLE diet_nutrition_snapshots (
   household_id uuid NOT NULL,
   event_ref text NOT NULL CHECK(event_ref ~ '^diet-[0-9a-f]{24}$'),
   member_id uuid NOT NULL,
   schema_version integer NOT NULL DEFAULT 1 CHECK(schema_version=1),
   input_hash text NOT NULL CHECK(input_hash ~ '^[0-9a-f]{64}$'),
   input_json jsonb NOT NULL CHECK(jsonb_typeof(input_json)='object'),
   estimate_json jsonb NOT NULL CHECK(jsonb_typeof(estimate_json)='object'),
   source text NOT NULL CHECK(source IN ('provider','model')),
   source_run_id uuid NOT NULL,
   created_at timestamptz NOT NULL DEFAULT now(),
   PRIMARY KEY(household_id,event_ref),
   FOREIGN KEY(household_id) REFERENCES households(id) ON DELETE RESTRICT,
   FOREIGN KEY(household_id,member_id) REFERENCES members(household_id,id) ON DELETE RESTRICT,
   FOREIGN KEY(household_id,source_run_id) REFERENCES agent_runs(household_id,id) ON DELETE RESTRICT
  );
  CREATE INDEX diet_nutrition_snapshots_source_run_idx ON diet_nutrition_snapshots(household_id,source_run_id);
 `.execute(database);
}
