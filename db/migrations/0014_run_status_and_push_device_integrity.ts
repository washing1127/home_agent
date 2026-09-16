import { sql, type Kysely } from 'kysely';

/** Freeze the stage-2 status vocabulary and bind push records to one device chain. */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE agent_run_transitions
      ADD CONSTRAINT agent_run_transitions_from_status_check CHECK (
        from_status IN (
          'queued', 'preparing_inputs', 'assembling_context', 'calling_model',
          'executing_tools', 'validating_actions', 'executing_actions', 'composing_response',
          'completed', 'completed_needs_confirmation', 'superseded', 'cancelled',
          'failed_retryable', 'failed_terminal'
        )
      ),
      ADD CONSTRAINT agent_run_transitions_to_status_check CHECK (
        to_status IN (
          'queued', 'preparing_inputs', 'assembling_context', 'calling_model',
          'executing_tools', 'validating_actions', 'executing_actions', 'composing_response',
          'completed', 'completed_needs_confirmation', 'superseded', 'cancelled',
          'failed_retryable', 'failed_terminal'
        )
      );
    ALTER TABLE device_sessions
      ADD UNIQUE (household_id, device_id, id);
    ALTER TABLE push_subscriptions
      ADD UNIQUE (household_id, device_id, id),
      ADD CONSTRAINT push_subscriptions_device_session_fk
        FOREIGN KEY (household_id, device_id, device_session_id)
        REFERENCES device_sessions (household_id, device_id, id) ON DELETE RESTRICT;
    ALTER TABLE push_attempts
      ADD CONSTRAINT push_attempts_device_subscription_fk
        FOREIGN KEY (household_id, device_id, push_subscription_id)
        REFERENCES push_subscriptions (household_id, device_id, id) ON DELETE RESTRICT;
    CREATE INDEX push_subscriptions_device_session_identity_idx
      ON push_subscriptions (household_id, device_id, device_session_id);
    CREATE INDEX push_attempts_device_subscription_idx
      ON push_attempts (household_id, device_id, push_subscription_id);
  `.execute(database);
}
