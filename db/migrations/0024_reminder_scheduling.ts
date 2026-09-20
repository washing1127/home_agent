import { sql, type Kysely } from 'kysely';

/** Forward-only reminder scheduling state. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
ALTER TABLE reminder_instances ADD COLUMN local_scheduled_at text;
ALTER TABLE reminder_instances ADD COLUMN delivery_mode text CHECK (delivery_mode IN ('notify','silent'));
ALTER TABLE reminder_instances ADD COLUMN public_version bigint NOT NULL DEFAULT 1 CHECK (public_version > 0);

CREATE TABLE reminder_instance_actions (
  id uuid PRIMARY KEY,
  household_id uuid NOT NULL,
  recipient_member_id uuid NOT NULL,
  reminder_instance_id uuid NOT NULL,
  action_key text NOT NULL CHECK (char_length(action_key) BETWEEN 1 AND 128),
  action text NOT NULL CHECK (action IN ('complete','snooze')),
  requested_scheduled_at timestamptz,
  result_instance_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, recipient_member_id, action_key),
  FOREIGN KEY (household_id, recipient_member_id) REFERENCES members (household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, reminder_instance_id) REFERENCES reminder_instances (household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, result_instance_id) REFERENCES reminder_instances (household_id, id) ON DELETE RESTRICT
);
CREATE INDEX reminder_instances_today_idx ON reminder_instances (household_id, scheduled_at, id) WHERE status IN ('pending','triggered','snoozed');
CREATE INDEX reminder_instance_actions_instance_idx ON reminder_instance_actions (household_id, reminder_instance_id);
  `.execute(database);
}
