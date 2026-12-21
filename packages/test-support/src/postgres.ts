import pg from 'pg';
import { migrateDatabaseUrl } from '@home-health/infrastructure/migrations';

/** Raw SQL is confined to this test-only boundary for direct constraint/EXPLAIN assertions. */
export interface TestDatabaseConnection {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: Row[] }>;
}
export interface TestDatabaseContext extends TestDatabaseConnection {
  transaction<Result>(work: (connection: TestDatabaseConnection) => Promise<Result>): Promise<Result>;
}
const contexts = new WeakMap<TestDatabaseContext, { pool: pg.Pool; connectionString: string }>();
export function validateTestDatabaseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('TEST_DATABASE_URL must be a loopback PostgreSQL test database'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
      || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.search !== '' || url.hash !== ''
      || !/^\/[a-zA-Z0-9_]*_test[a-zA-Z0-9_]*$/.test(url.pathname)) {
    throw new Error('TEST_DATABASE_URL must use loopback, a database name containing _test, and no URL options');
  }
  return url.toString();
}
export async function createTestDatabase(): Promise<TestDatabaseContext> {
  const connectionString = validateTestDatabaseUrl(process.env.TEST_DATABASE_URL ?? '');
  const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 5_000 });
  const context: TestDatabaseContext = {
    async query<Row extends Record<string, unknown>>(text: string, values?: readonly unknown[]) {
      const result = await pool.query<Row>(text, values ? [...values] : undefined);
      return { rows: result.rows };
    },
    async transaction<Result>(work: (connection: TestDatabaseConnection) => Promise<Result>) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({ async query<Row extends Record<string, unknown>>(text: string, values?: readonly unknown[]) {
          const result = await client.query<Row>(text, values ? [...values] : undefined);
          return { rows: result.rows };
        } });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
  };
  try { await pool.query('SELECT 1'); } catch (error) { await pool.end(); throw error; }
  contexts.set(context, { pool, connectionString });
  return context;
}
function state(database: TestDatabaseContext) {
  const result = contexts.get(database);
  if (!result) throw new Error('Unknown or closed test database');
  validateTestDatabaseUrl(result.connectionString);
  return result;
}
export async function migrateTestDatabase(database: TestDatabaseContext): Promise<void> {
  await migrateDatabaseUrl(state(database).connectionString);
}
export async function closeTestDatabase(database: TestDatabaseContext): Promise<void> {
  await state(database).pool.end();
  contexts.delete(database);
}

export async function captureMemberEventWakeup(database: TestDatabaseContext, action: () => Promise<void>, timeoutMs = 5_000): Promise<string> {
  const client = await state(database).pool.connect();
  try {
    await client.query('LISTEN home_health_member_events');
    const notification = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('member event notification timeout')), timeoutMs);
      client.once('notification', message => { clearTimeout(timer); resolve(message.payload ?? ''); });
    });
    await action();
    return await notification;
  } finally {
    await client.query('UNLISTEN home_health_member_events').catch(() => undefined);
    client.release();
  }
}

/** Fixed allowlist only: no DROP SCHEMA, dynamic relation discovery, or CASCADE. */
export async function resetTestDatabase(database: TestDatabaseContext): Promise<void> {
  const { pool } = state(database);
  await pool.query(`TRUNCATE TABLE
    message_favorites,
    scale_sessions,
    member_aliases,
    member_relationships,
    diet_nutrition_snapshots,
    food_catalog_cache,
    member_ui_preferences,
    member_avatar_settings,
    avatar_assets,
    member_events,
    member_event_streams,
    reply_streams,
    tts_caches,
    households,
    members,
    member_credentials,
    member_profile_records,
    member_profile_versions,
    invitations,
    devices,
    device_sessions,
    conversations,
    messages,
    attachment_blobs,
    attachments,
    attachment_processing_plans,
    attachment_derivatives,
    agent_runs,
    agent_run_messages,
    agent_run_transitions,
    provider_calls,
    model_calls,
    tool_calls,
    action_proposals,
    action_executions,
    health_events,
    health_event_revisions,
    health_event_members,
    health_event_member_details,
    health_event_relations,
    examination_reports,
    examination_report_versions,
    examination_items,
    examination_item_revisions,
    nutrition_estimates,
    nutrition_items,
    memories,
    memory_versions,
    memory_members,
    memory_suppressions,
    family_knowledge,
    family_knowledge_versions,
    family_knowledge_applicable_members,
    confirmation_requests,
    reminders,
    reminder_versions,
    reminder_instances,
    reminder_instance_actions,
    push_subscriptions,
    push_attempts,
    processing_batches,
    topics,
    topic_members,
    message_topics,
    summaries,
    summary_members,
    summary_dependencies,
    task_records,
    task_attempts,
    idempotency_records,
    audit_events,
    daily_member_activity,
    source_items,
    health_event_sources,
    memory_version_sources,
    profile_version_sources,
    examination_report_sources,
    examination_item_sources,
    family_knowledge_version_sources,
    reminder_sources,
    summary_sources
  RESTART IDENTITY`);
}
