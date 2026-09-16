import { sql } from 'kysely';
import { assertUuid, domainRecord, type Executor, type RecordOf, type Page, type PageOptions } from './base';

function scope(householdId: string, memberId: string, options: PageOptions): number {
  assertUuid(householdId); assertUuid(memberId);
  if (options.after !== undefined) assertUuid(options.after);
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid page size');
  return limit;
}
function page<Record>(items: Record[], ids: unknown[], limit: number): Page<Record> {
  return { items: items.slice(0, limit), nextCursor: items.length > limit ? String(ids[limit - 1]) : null };
}
/** Fixed retrieval primitives with explicit UUID cursors. Relevance ranking belongs to stage 9. */
export function eventQueries(database: Executor) {
  return {
    async listEffectiveForMember(householdId: string, memberId: string, options: PageOptions = {}): Promise<Page<RecordOf<'health_events'>>> {
      const limit = scope(householdId, memberId, options);
      const cursor = options.after ? sql`AND e.id < ${options.after}` : sql``;
      const { rows } = await sql<Record<string, unknown>>`SELECT e.* FROM health_event_members m JOIN health_events e ON e.household_id = m.household_id AND e.id = m.health_event_id WHERE e.household_id = ${householdId} AND m.member_id = ${memberId} AND e.confirmation_status = 'effective' AND e.superseded_by_event_id IS NULL AND e.event_state IN ('occurred', 'ongoing') ${cursor} ORDER BY e.id DESC LIMIT ${limit + 1}`.execute(database);
      return page(rows.map((row) => domainRecord('health_events', row)), rows.map((row) => row.id), limit);
    },
    async listRecordedByMemberIncludingHistory(householdId: string, memberId: string, options: PageOptions = {}): Promise<Page<RecordOf<'health_events'>>> {
      const limit = scope(householdId, memberId, options);
      const cursor = options.after ? sql`AND id < ${options.after}` : sql``;
      const { rows } = await sql<Record<string, unknown>>`SELECT * FROM health_events WHERE household_id = ${householdId} AND recorded_by_member_id = ${memberId} ${cursor} ORDER BY id DESC LIMIT ${limit + 1}`.execute(database);
      return page(rows.map((row) => domainRecord('health_events', row)), rows.map((row) => row.id), limit);
    },
  };
}
export type CurrentMemory = { memory: RecordOf<'memories'>; version: RecordOf<'memory_versions'> };
export function memoryQueries(database: Executor) {
  async function list(householdId: string, memberId: string, effective: boolean, options: PageOptions): Promise<Page<CurrentMemory>> {
    const limit = scope(householdId, memberId, options);
    const cursor = options.after ? sql`AND m.id < ${options.after}` : sql``;
    const condition = effective ? sql`m.status = 'active' AND v.confirmation_status = 'effective' AND (v.effective_from IS NULL OR v.effective_from <= now()) AND (v.effective_until IS NULL OR v.effective_until > now())` : sql`m.status IN ('active', 'pending') AND v.confirmation_status IN ('candidate', 'pending_confirmation')`;
    // Keep native timestamp decoding; immutable version IDs remain stable between these reads.
    const { rows } = await sql<Record<string, unknown>>`SELECT m.* FROM memories m JOIN memory_versions v ON v.household_id = m.household_id AND v.memory_id = m.id AND v.id = m.current_version_id WHERE m.household_id = ${householdId} AND (m.primary_member_id = ${memberId} OR EXISTS (SELECT 1 FROM memory_members mm WHERE mm.household_id = m.household_id AND mm.memory_id = m.id AND mm.member_id = ${memberId})) AND ${condition} ${cursor} ORDER BY m.id DESC LIMIT ${limit + 1}`.execute(database);
    if (rows.length === 0) return { items: [], nextCursor: null };
    const { rows: versions } = await sql<Record<string, unknown>>`SELECT * FROM memory_versions WHERE household_id = ${householdId} AND id IN (${sql.join(rows.map((row) => sql`${row.current_version_id}`))})`.execute(database);
    const byId = new Map(versions.map((row) => [row.id, row]));
    const items = rows.map((row) => ({ memory: domainRecord('memories', row), version: domainRecord('memory_versions', byId.get(row.current_version_id)!) }));
    return page(items, rows.map((row) => row.id), limit);
  }
  return {
    listEffectiveForMember: (householdId: string, memberId: string, options: PageOptions = {}) => list(householdId, memberId, true, options),
    listPendingForMember: (householdId: string, memberId: string, options: PageOptions = {}) => list(householdId, memberId, false, options),
  };
}
