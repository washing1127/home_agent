import { Type } from '@sinclair/typebox';
import { sql, type Kysely, type Transaction, type RawBuilder } from 'kysely';
import { JsonValueRef, SafeIdentifierSchema, StrictDictionary, StrictObject, UUIDSchema, parseOrThrow } from '../../../contracts/src/common';
import { localDate, dietEventRef, type DietDay, buildDailyDietContext, resolveDietScopeDate, type DailyDietContext, type DailyDietContextInput, type DailyDietRecord } from '../../../application/src/health-insights/daily-diet-context';
import type { DatabaseSchema } from './schema';

const InputSchema = StrictObject({ householdId: UUIDSchema, currentEventIds: Type.Array(UUIDSchema, { maxItems: 128 }), memberRefs: StrictDictionary(SafeIdentifierSchema, UUIDSchema, { maxProperties: 64 }) });
const NullableString = Type.Union([Type.String(), Type.Null()]);
const RecordSchema = StrictObject({
  eventId: UUIDSchema, householdId: UUIDSchema, memberId: UUIDSchema, memberCount: Type.Integer({ minimum: 1 }),
  eventKind: Type.String(), eventState: Type.String(), confirmationStatus: Type.String(), superseded: Type.Boolean(),
  occurredAt: NullableString, originalTimeExpression: NullableString, sourceMessageCreatedAt: NullableString, sourceMessageText:NullableString, timezone: Type.String(),
  occurredEndAt: NullableString, timePrecision: Type.String(),
  details: JsonValueRef, personalDetails: JsonValueRef, personalStatus: NullableString, currentVersion: Type.Integer({ minimum: 1 }),
  personalVersion: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]), detailsTruncated: Type.Boolean(),
});
type Executor = Transaction<DatabaseSchema>;
const timestamp = (value: unknown) => value instanceof Date ? value.toISOString() : value === null ? null : String(value);

async function rowsFor(tx: Executor, householdId: string, where: RawBuilder<unknown>, limit: number): Promise<DailyDietRecord[]> {
  const result = await sql<Record<string, unknown>>`
    SELECT e.id AS "eventId", e.household_id AS "householdId", hm.member_id AS "memberId",
      (SELECT count(*)::integer FROM health_event_members all_members WHERE all_members.household_id=e.household_id AND all_members.health_event_id=e.id) AS "memberCount",
      e.event_kind AS "eventKind", e.event_state AS "eventState", e.confirmation_status AS "confirmationStatus", (e.superseded_by_event_id IS NOT NULL) AS superseded,
      coalesce(md.occurred_start_at,e.occurred_start_at) AS "occurredAt", e.original_time_expression AS "originalTimeExpression", source.message_created_at AS "sourceMessageCreatedAt", source.message_text AS "sourceMessageText", e.timezone,
      coalesce(md.occurred_end_at,e.occurred_end_at) AS "occurredEndAt", coalesce(md.time_precision,e.time_precision) AS "timePrecision",
      CASE WHEN octet_length(e.event_data_json::text)<=8000 THEN e.event_data_json ELSE 'null'::jsonb END AS details,
      CASE WHEN octet_length(md.detail_json::text)<=8000 THEN md.detail_json ELSE 'null'::jsonb END AS "personalDetails",
      md.confirmation_status AS "personalStatus", e.current_revision_no AS "currentVersion", md.current_revision_no AS "personalVersion",
      (octet_length(e.event_data_json::text)>8000 OR coalesce(octet_length(md.detail_json::text)>8000,false)) AS "detailsTruncated"
    FROM health_events e
    JOIN health_event_members hm ON hm.household_id=e.household_id AND hm.health_event_id=e.id
    LEFT JOIN health_event_member_details md ON md.household_id=e.household_id AND md.health_event_id=e.id AND md.member_id=hm.member_id
    LEFT JOIN LATERAL (
      SELECT m.created_at AS message_created_at, m.original_text AS message_text
      FROM health_event_sources hs
      JOIN source_items si ON si.household_id=hs.household_id AND si.id=hs.source_item_id
      LEFT JOIN attachment_derivatives d ON d.household_id=si.household_id AND d.id=si.attachment_derivative_id
      LEFT JOIN attachments a ON a.household_id=si.household_id AND a.id=coalesce(si.attachment_id,d.attachment_id)
      JOIN messages m ON m.household_id=si.household_id AND m.id=coalesce(si.message_id,a.message_id) AND m.role='user'
      WHERE hs.household_id=e.household_id AND hs.health_event_id=e.id AND hs.usage_role='original_statement'
      ORDER BY m.created_at DESC, m.id DESC LIMIT 1
    ) source ON true
    WHERE e.household_id=${householdId} AND (${where})
    ORDER BY coalesce(md.occurred_start_at,e.occurred_start_at,source.message_created_at) DESC NULLS LAST,e.id,hm.member_id
    LIMIT ${limit}
  `.execute(tx);
  return result.rows.map(row => parseOrThrow(RecordSchema, { ...row, occurredAt: timestamp(row.occurredAt), occurredEndAt: timestamp(row.occurredEndAt), sourceMessageCreatedAt: timestamp(row.sourceMessageCreatedAt) }));
}

/** Independent read-only snapshot: current receipt targets determine all subjects and day scopes. */
export async function readDailyDietContext(db: Kysely<DatabaseSchema>, value: DailyDietContextInput, options: { maxReadRows?: number } = {}): Promise<DailyDietContext> {
  const input = parseOrThrow(InputSchema, value), maxReadRows = options.maxReadRows ?? 2_000;
  if (!Number.isSafeInteger(maxReadRows) || maxReadRows < 1 || maxReadRows > 10_000) throw new Error('DAILY_DIET_READ_LIMIT_INVALID');
  const currentIds = [...new Set(input.currentEventIds)], memberIds = [...new Set(Object.values(input.memberRefs))];
  if (!currentIds.length || !memberIds.length) return { groups: [], coverageNotes: [] };
  return db.transaction().setIsolationLevel('repeatable read').execute(async tx => {
    await sql`SET TRANSACTION READ ONLY`.execute(tx);
    await sql`SELECT set_config('statement_timeout','5000',true),set_config('lock_timeout','5000',true)`.execute(tx);
    const currentRows = await rowsFor(tx, input.householdId, sql`e.id=ANY(${sql.val(currentIds)}::uuid[]) AND hm.member_id=ANY(${sql.val(memberIds)}::uuid[])`, 4097);
    const notDiet = new Set(currentRows.filter(row => row.eventKind !== 'diet').map(row => row.eventId));
    const scopeInput = { ...input, currentEventIds: currentIds.filter(id => !notDiet.has(id)) };
    const scopes = new Map<string, { memberId: string; date: string; timezone: string }>();
    for (const row of currentRows) {
      if (row.eventKind !== 'diet' || row.eventState !== 'occurred' || row.confirmationStatus !== 'effective' || row.superseded) continue;
      const date = resolveDietScopeDate(row);
      if (date) scopes.set(JSON.stringify([row.memberId, date, row.timezone]), { memberId: row.memberId, date, timezone: row.timezone });
    }
    const selectedScopes = [...scopes.values()].slice(0, 32);
    if (!selectedScopes.length) return buildDailyDietContext(scopeInput, currentRows, []);
    // Undated records are also fetched: they may resolve through their immutable
    // source message, otherwise they become an explicit coverage gap, never zero.
    const history = await historyFor(tx, input.householdId, selectedScopes, maxReadRows);
    return buildDailyDietContext(scopeInput, currentRows.slice(0, 4096), history.slice(0, maxReadRows), { readTruncated: history.length > maxReadRows || currentRows.length > 4096 });
  });
}

type Scope = { memberId: string; date: string; timezone: string };
async function historyFor(tx: Executor, householdId: string, scopes: Scope[], maxReadRows: number) {
    const periods = scopes.map(scope => sql`(hm.member_id=${scope.memberId} AND (coalesce(md.occurred_start_at,e.occurred_start_at) IS NULL OR coalesce(md.time_precision,e.time_precision)='range' OR (coalesce(md.occurred_start_at,e.occurred_start_at) AT TIME ZONE ${scope.timezone})::date=${scope.date}::date OR (e.current_revision_no=1 AND md.id IS NULL AND e.original_time_expression ~ '^(今天|今日|昨天|昨日|前天|今早|今晨|今晚|昨早|昨晨|昨晚|前晚)' AND (source.message_created_at AT TIME ZONE ${scope.timezone})::date BETWEEN ${scope.date}::date AND (${scope.date}::date + 2))))`);
    return rowsFor(tx, householdId, sql`e.event_kind='diet' AND e.event_state='occurred' AND e.confirmation_status='effective' AND e.superseded_by_event_id IS NULL AND (${sql.join(periods, sql` OR `)})`, maxReadRows + 1);
}

// A question or withdrawal may have no active receipt to anchor the date.
export async function readDietDay(db: Kysely<DatabaseSchema>, householdId: string, memberRef: string, scope: Scope): Promise<DietDay> {
  parseOrThrow(InputSchema, { householdId, memberRefs: { [memberRef]: scope.memberId }, currentEventIds: [] });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scope.date)) throw new Error('INVALID_DIET_DAY');
  return db.transaction().setIsolationLevel('repeatable read').execute(async tx => {
    await sql`SET TRANSACTION READ ONLY`.execute(tx);
    await sql`SELECT set_config('statement_timeout','5000',true)`.execute(tx);
    const history = await historyFor(tx, householdId, [scope], 2000);
    const rows = history.slice(0,2000).filter(row => row.memberId === scope.memberId);
    const input = { householdId, currentEventIds: [], memberRefs: { [memberRef]: scope.memberId } };
    const context = buildDailyDietContext(input, [], rows, { day: scope, readTruncated: history.length > 2000 });
    const visible = new Set(context.groups.flatMap(group => group.items.map(item => item.eventRef)));
    return { context, records: rows.filter(row => visible.has(dietEventRef(row))).map(row => ({
      eventId: row.eventId, eventRef: dietEventRef(row), version: row.currentVersion,
      shared: row.memberCount !== 1 || row.personalVersion != null,
      sourceDate: row.sourceMessageCreatedAt ? localDate(row.sourceMessageCreatedAt, scope.timezone) : null,
    })) };
  });
}
