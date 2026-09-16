import { newDatabaseId } from '@home-health/infrastructure';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import {
  closeTestDatabase,
  createTestDatabase,
  migrateTestDatabase,
  resetTestDatabase,
  type TestDatabaseConnection,
  type TestDatabaseContext,
} from '@home-health/test-support';

const householdId = '00000000-0000-7000-8000-000000000101';
const memberId = '00000000-0000-7000-8000-000000000102';
const memoryId = '00000000-0000-7000-8000-000000000103';
const memoryVersionId = '00000000-0000-7000-8000-000000000104';

type ExplainRow = { 'QUERY PLAN': unknown };
type IndexRow = { indexdef: string; indexname: string };

let database: TestDatabaseContext;

async function insertSearchableMemory(connection: TestDatabaseConnection): Promise<void> {
  await connection.query('SET CONSTRAINTS ALL DEFERRED');
  await connection.query(
    `INSERT INTO households (id, name, default_timezone, status)
     VALUES ($1, 'index test household', 'Asia/Shanghai', 'active')`,
    [householdId],
  );
  await connection.query(
    `INSERT INTO members (
       id, household_id, member_kind, role, display_name, preferred_name, status
     ) VALUES ($1, $2, 'login_capable', 'member', 'index member', 'index member', 'active')`,
    [memberId, householdId],
  );
  await connection.query(
    `INSERT INTO memories (id, household_id, memory_type, current_version_id, status)
     VALUES ($1, $2, 'general_health', $3, 'active')`,
    [memoryId, householdId, memoryVersionId],
  );
  await connection.query(
    `INSERT INTO memory_versions (
       id, memory_id, version_no, schema_version, content_json, normalized_text,
       recorded_by_member_id, statement_kind, confirmation_status, household_id
     ) VALUES (
       $1, $2, 1, 1, $3::jsonb, '反复腹痛，晚餐后更明显', $4,
       'self_report', 'effective', $5
     )`,
    [
      memoryVersionId,
      memoryId,
      JSON.stringify({ note: 'searchable test memory' }),
      memberId,
      householdId,
    ],
  );
}

function readPlan(value: unknown): Record<string, unknown> {
  if (!Array.isArray(value) || value.length !== 1) {
    throw new Error('EXPLAIN (FORMAT JSON) did not return exactly one plan document.');
  }
  const document = value[0];
  if (typeof document !== 'object' || document === null || !('Plan' in document)) {
    throw new Error('EXPLAIN (FORMAT JSON) result did not contain a Plan object.');
  }
  const plan = document.Plan;
  if (typeof plan !== 'object' || plan === null) {
    throw new Error('EXPLAIN Plan was not an object.');
  }
  return plan as Record<string, unknown>;
}

function indexNames(plan: Record<string, unknown>): string[] {
  const names = typeof plan['Index Name'] === 'string' ? [plan['Index Name']] : [];
  const children = plan.Plans;
  if (!Array.isArray(children)) {
    return names;
  }
  for (const child of children) {
    if (typeof child === 'object' && child !== null) {
      names.push(...indexNames(child as Record<string, unknown>));
    }
  }
  return names;
}

describe('database search indexes', () => {
  beforeAll(async () => {
    database = await createTestDatabase();
    await migrateTestDatabase(database);
  });

  afterEach(async () => {
    await resetTestDatabase(database);
  });

  afterAll(async () => {
    if (database !== undefined) {
      await closeTestDatabase(database);
    }
  });

  test('installs pg_trgm and exposes a GIN trigram index for normalized memory text', async () => {
    const extension = await database.query<{ extname: string }>(
      "SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'",
    );
    expect(extension.rows).toEqual([{ extname: 'pg_trgm' }]);

    const indexes = await database.query<IndexRow>(
      `SELECT indexname, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = 'memory_versions'
         AND indexname = 'memory_versions_normalized_text_trgm_idx'`,
    );
    expect(indexes.rows).toHaveLength(1);
    expect(indexes.rows[0]?.indexdef).toMatch(/USING gin/i);
    expect(indexes.rows[0]?.indexdef).toContain('gin_trgm_ops');
  });

  test('uses the normalized-memory trigram index for a fixed three-character Chinese substring candidate query', async () => {
    await database.transaction(insertSearchableMemory);
    // Fixed fixture statistics make planner cost assertions independent of empty-table estimates.
    await database.query('ANALYZE memory_versions');

    const explain = await database.transaction(async (connection) => {
      await connection.query('SET LOCAL enable_seqscan = off');
      return connection.query<ExplainRow>(
        `EXPLAIN (FORMAT JSON, COSTS true)
         SELECT id
         FROM memory_versions
         WHERE normalized_text ILIKE $1`,
        ['%反复腹%'],
      );
    });
    // Two-character terms contain no complete trigram; correctness is supported,
    // but the cost ceiling below deliberately measures a three-character candidate.
    const shortTerm = await database.query('SELECT id FROM memory_versions WHERE normalized_text ILIKE $1', ['%腹痛%']);
    expect(shortTerm.rows).toHaveLength(1);
    const plan = readPlan(explain.rows[0]?.['QUERY PLAN']);

    expect(indexNames(plan)).toContain('memory_versions_normalized_text_trgm_idx');
    expect(plan['Total Cost']).toBeLessThan(100);
  });
  test('naturally selects the event kind/time B-tree for a selective bounded timeline query', async () => {
    await database.transaction(insertSearchableMemory);
    const ids = Array.from({ length: 12_000 }, () => newDatabaseId());
    await database.query(
      `INSERT INTO health_events (
         id, household_id, event_kind, event_schema_version, event_data_json,
         recorded_by_member_id, occurred_start_at, time_precision, event_state,
         confirmation_status, statement_kind, current_revision_no
       ) SELECT fixture.id, $1,
         CASE WHEN fixture.ordinal % 400 = 0 THEN 'symptom' ELSE 'measurement' END,
         1, '{}'::jsonb, $2, '2050-01-01T00:00:00Z'::timestamptz + fixture.ordinal * interval '1 minute',
         'instant', 'occurred', 'effective', 'self_report', 1
       FROM unnest($3::uuid[]) WITH ORDINALITY AS fixture(id, ordinal)`,
      [householdId, memberId, ids],
    );
    await database.query('ANALYZE health_events');
    const settings = await database.query<{ enable_seqscan: string }>('SHOW enable_seqscan');
    expect(settings.rows[0]?.enable_seqscan).toBe('on');
    const explain = await database.query<ExplainRow>(
      `EXPLAIN (FORMAT JSON, COSTS true)
       SELECT id FROM health_events
       WHERE household_id = $1 AND event_kind = 'symptom'
         AND occurred_start_at >= '2050-01-07T22:40:00Z'::timestamptz
       ORDER BY occurred_start_at DESC LIMIT 50`,
      [householdId],
    );
    const plan = readPlan(explain.rows[0]?.['QUERY PLAN']);
    expect(indexNames(plan)).toContain('health_events_kind_time_idx');
    expect(plan['Total Cost']).toBeLessThan(500);
    expect(plan['Plan Rows']).toBeLessThanOrEqual(50);
    const candidates = await database.query(
      `SELECT id FROM health_events
       WHERE household_id = $1 AND event_kind = 'symptom'
         AND occurred_start_at >= '2050-01-07T22:40:00Z'::timestamptz`,
      [householdId],
    );
    expect(candidates.rows).toHaveLength(6);
  });

});
