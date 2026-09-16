import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import {
  closeTestDatabase,
  createTestDatabase,
  migrateTestDatabase,
  resetTestDatabase,
  type TestDatabaseConnection,
  type TestDatabaseContext,
} from '@home-health/test-support';

const ids = {
  householdA: '00000000-0000-7000-8000-000000000001',
  householdB: '00000000-0000-7000-8000-000000000002',
  memberA: '00000000-0000-7000-8000-000000000011',
  memberB: '00000000-0000-7000-8000-000000000012',
  event: '00000000-0000-7000-8000-000000000021',
  eventDetail: '00000000-0000-7000-8000-000000000022',
  memoryA: '00000000-0000-7000-8000-000000000031',
  memoryB: '00000000-0000-7000-8000-000000000032',
  memoryVersionB: '00000000-0000-7000-8000-000000000041',
} as const;

let database: TestDatabaseContext;

async function insertHousehold(connection: TestDatabaseConnection, id: string): Promise<void> {
  await connection.query(
    `INSERT INTO households (id, name, default_timezone, status)
     VALUES ($1, $2, 'Asia/Shanghai', 'active')`,
    [id, `test household ${id.slice(-4)}`],
  );
}

async function insertMember(
  connection: TestDatabaseConnection,
  id: string,
  householdId: string,
): Promise<void> {
  await connection.query(
    `INSERT INTO members (
       id, household_id, member_kind, role, display_name, preferred_name, status
     ) VALUES ($1, $2, 'login_capable', 'member', $3, $3, 'active')`,
    [id, householdId, `member ${id.slice(-4)}`],
  );
}

async function insertHealthEvent(
  connection: TestDatabaseConnection,
  eventId: string,
  householdId: string,
  recordedByMemberId: string,
): Promise<void> {
  await connection.query(
    `INSERT INTO health_events (
       id, household_id, event_kind, event_schema_version, event_data_json,
       recorded_by_member_id, time_precision, event_state, confirmation_status,
       statement_kind, current_revision_no
     ) VALUES (
       $1, $2, 'symptom', 1, $3::jsonb, $4, 'unknown', 'occurred',
       'effective', 'family_report', 1
     )`,
    [eventId, householdId, JSON.stringify({ symptom: 'test symptom' }), recordedByMemberId],
  );
}

describe('database constraints', () => {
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

  test('rejects an event whose household and recorder belong to different households', async () => {
    await insertHousehold(database, ids.householdA);
    await insertHousehold(database, ids.householdB);
    await insertMember(database, ids.memberA, ids.householdA);
    await insertMember(database, ids.memberB, ids.householdB);

    await expect(
      insertHealthEvent(database, ids.event, ids.householdA, ids.memberB),
    ).rejects.toMatchObject({ code: '23503' });
  });

  test('rejects a memory current version that belongs to another memory at transaction commit', async () => {
    await expect(database.transaction(async (connection) => {
      await connection.query('SET CONSTRAINTS ALL DEFERRED');
      await insertHousehold(connection, ids.householdA);
      await insertMember(connection, ids.memberA, ids.householdA);

      await connection.query(
        `INSERT INTO memories (id, household_id, memory_type, current_version_id, status)
         VALUES
           ($1, $2, 'general_health', $3, 'active'),
           ($4, $2, 'general_health', $3, 'active')`,
        [ids.memoryA, ids.householdA, ids.memoryVersionB, ids.memoryB],
      );
      await connection.query(
        `INSERT INTO memory_versions (
           id, memory_id, version_no, schema_version, content_json, normalized_text,
           recorded_by_member_id, statement_kind, confirmation_status, household_id
         ) VALUES (
           $1, $2, 1, 1, $3::jsonb, 'family history test', $4,
           'self_report', 'effective', $5
         )`,
        [
          ids.memoryVersionB,
          ids.memoryB,
          JSON.stringify({ note: 'version belongs to memory B' }),
          ids.memberA,
          ids.householdA,
        ],
      );
    })).rejects.toMatchObject({ code: '23503' });
  });

  test('rejects a shared-event member detail for a member not linked to that event', async () => {
    await insertHousehold(database, ids.householdA);
    await insertMember(database, ids.memberA, ids.householdA);
    await insertMember(database, ids.memberB, ids.householdA);
    await insertHealthEvent(database, ids.event, ids.householdA, ids.memberA);
    await database.query(
      `INSERT INTO health_event_members (health_event_id, member_id, relation_kind, household_id, id)
       VALUES ($1, $2, 'subject', $3, $4)`,
      [ids.event, ids.memberA, ids.householdA, '00000000-0000-7000-8000-000000000051'],
    );

    await expect(database.query(
      `INSERT INTO health_event_member_details (
         id, health_event_id, member_id, detail_schema_version, detail_json,
         time_precision, confirmation_status, current_revision_no, household_id
       ) VALUES ($1, $2, $3, 1, $4::jsonb, 'unknown', 'effective', 1, $5)`,
      [
        ids.eventDetail,
        ids.event,
        ids.memberB,
        JSON.stringify({ severity: 'mild' }),
        ids.householdA,
      ],
    )).rejects.toMatchObject({ code: '23503' });
  });
});
