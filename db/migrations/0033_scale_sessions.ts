import { sql, type Kysely } from 'kysely';

export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE scale_sessions (
      request_id uuid PRIMARY KEY,
      household_id uuid NOT NULL REFERENCES households(id),
      session_id uuid NOT NULL,
      operator_id uuid NOT NULL,
      subject_id uuid NOT NULL,
      started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      expires_at timestamptz NOT NULL DEFAULT statement_timestamp() + interval '60 seconds',
      status text NOT NULL DEFAULT 'waiting'
        CHECK (status IN ('waiting','connected','completed','cancelled','expired','failed')),
      grams integer CHECK (grams BETWEEN 5000 AND 180000),
      CHECK ((status='completed') = (grams IS NOT NULL)),
      FOREIGN KEY (household_id, session_id) REFERENCES device_sessions(household_id, id),
      FOREIGN KEY (household_id, operator_id) REFERENCES members(household_id, id),
      FOREIGN KEY (household_id, subject_id) REFERENCES members(household_id, id)
    );
    CREATE UNIQUE INDEX one_active_scale_session ON scale_sessions(household_id)
      WHERE status IN ('waiting','connected');
    CREATE INDEX scale_session_history ON scale_sessions(session_id, started_at DESC);
  `.execute(database);
}
