import { Type, type Static } from '@sinclair/typebox';
import { sql, type Kysely, type Transaction } from 'kysely';
import { parseOrThrow, StrictObject, UUIDSchema } from '../../../contracts/src/common';
import type { DatabaseSchema } from './schema';

const InputSchema = StrictObject({ householdId: UUIDSchema, memberIds: Type.Array(UUIDSchema, { maxItems: 64 }), asOf: Type.String({ format: 'date-time', maxLength: 64 }), timezone: Type.String({ minLength: 1, maxLength: 64 }) });
const NullableTimestamp = Type.Union([Type.String({ format: 'date-time' }), Type.Null()]);
const ActivitySchema = StrictObject({ memberId: UUIDSchema, canChat: Type.Boolean(), lastChatAt: NullableTimestamp, recentChatDates: Type.Array(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }), { maxItems: 12, uniqueItems: true }), lastHealthReportAt: NullableTimestamp });
export type FamilyActivity = Static<typeof ActivitySchema>;
type Executor = Kysely<DatabaseSchema> | Transaction<DatabaseSchema>;
const timestamp = (value: unknown) => value instanceof Date ? value.toISOString() : value;

/** Metadata only: a report by a relative is not a chat by its health subject. */
export async function readFamilyActivity(db: Executor, householdId: string, memberIds: readonly string[], asOf: string, timezone = 'Asia/Shanghai'): Promise<FamilyActivity[]> {
  const input = parseOrThrow(InputSchema, { householdId, memberIds: [...memberIds], asOf, timezone });
  if (!Number.isFinite(Date.parse(input.asOf))) throw new Error('FAMILY_ACTIVITY_TIME_INVALID');
  new Intl.DateTimeFormat('en-CA', { timeZone: input.timezone }).format(new Date(input.asOf));
  if (!input.memberIds.length) return [];
  const result = await sql<Record<string, unknown>>`
    WITH report_sources AS (
      SELECT hm.member_id, hs.source_item_id
      FROM health_events e
      JOIN health_event_members hm ON hm.household_id=e.household_id AND hm.health_event_id=e.id
      JOIN health_event_sources hs ON hs.household_id=e.household_id AND hs.health_event_id=e.id AND hs.usage_role='original_statement'
      WHERE e.household_id=${input.householdId} AND hm.member_id=ANY(${sql.val(input.memberIds)}::uuid[])
        AND e.confirmation_status='effective' AND e.event_state<>'cancelled' AND e.superseded_by_event_id IS NULL
      UNION
      SELECT coalesce(mm.member_id,m.primary_member_id), vs.source_item_id
      FROM memories m
      JOIN memory_versions v ON v.household_id=m.household_id AND v.id=m.current_version_id
      LEFT JOIN memory_members mm ON mm.household_id=m.household_id AND mm.memory_id=m.id
      JOIN memory_version_sources vs ON vs.household_id=m.household_id AND vs.memory_version_id=v.id AND vs.usage_role='original_statement'
      WHERE m.household_id=${input.householdId} AND m.status='active' AND v.confirmation_status='effective'
        AND coalesce(mm.member_id,m.primary_member_id)=ANY(${sql.val(input.memberIds)}::uuid[])
        AND (v.effective_from IS NULL OR v.effective_from<=${new Date(input.asOf)})
        AND (v.effective_until IS NULL OR v.effective_until>${new Date(input.asOf)})
    ), reports AS (
      SELECT rs.member_id, max(msg.created_at) AS reported_at
      FROM report_sources rs
      JOIN source_items si ON si.household_id=${input.householdId} AND si.id=rs.source_item_id
      LEFT JOIN attachment_derivatives d ON d.household_id=si.household_id AND d.id=si.attachment_derivative_id
      LEFT JOIN attachments a ON a.household_id=si.household_id AND a.id=coalesce(si.attachment_id,d.attachment_id)
      JOIN messages msg ON msg.household_id=si.household_id AND msg.id=coalesce(si.message_id,a.message_id)
      WHERE msg.role='user' AND msg.created_at<=${new Date(input.asOf)}
      GROUP BY rs.member_id
    )
    SELECT member.id AS "memberId", (member.member_kind='login_capable') AS "canChat",
      (SELECT max(msg.created_at) FROM messages msg WHERE msg.household_id=member.household_id AND msg.operator_member_id=member.id AND msg.role='user' AND msg.created_at<=${new Date(input.asOf)}) AS "lastChatAt",
      ARRAY(SELECT DISTINCT (msg.created_at AT TIME ZONE ${input.timezone})::date::text AS day
        FROM messages msg WHERE msg.household_id=member.household_id AND msg.operator_member_id=member.id AND msg.role='user' AND msg.created_at<=${new Date(input.asOf)} ORDER BY day DESC LIMIT 12) AS "recentChatDates",
      reports.reported_at AS "lastHealthReportAt"
    FROM members member LEFT JOIN reports ON reports.member_id=member.id
    WHERE member.household_id=${input.householdId} AND member.id=ANY(${sql.val(input.memberIds)}::uuid[]) AND member.status='active'
    ORDER BY member.id
  `.execute(db);
  return result.rows.map(row => parseOrThrow(ActivitySchema, { ...row, lastChatAt: timestamp(row.lastChatAt), lastHealthReportAt: timestamp(row.lastHealthReportAt) }));
}
