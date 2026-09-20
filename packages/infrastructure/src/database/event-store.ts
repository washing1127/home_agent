import { sql, type Kysely, type Transaction } from 'kysely';
import { parseOrThrow, SseEnvelopeSchema, type SseEnvelope, type SseEventInput } from '../../../contracts/src';
import type { DatabaseSchema, JsonValue } from './schema';

export const MEMBER_EVENT_CHANNEL = 'home_health_member_events';
export const MEMBER_EVENT_WAKEUP = 'changed';
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

export type MemberEventIdentity = Readonly<{ householdId: string; memberId: string }>;
export type AppendMemberEventInput = SseEventInput & Readonly<{ occurredAt?: Date; expiresAt?: Date; targetConnectionId?: string }>;
export type ReplayResult =
  | Readonly<{ kind: 'events'; events: readonly SseEnvelope[]; watermark: string; scanWatermark: string; nextCursor: string }>
  | Readonly<{ kind: 'resync_required'; reason: 'cursor_invalid' | 'cursor_expired' | 'authorization_scope_changed'; watermark: string }>;

/** Append inside the caller's transaction so business state and its public event commit together. */
export async function appendMemberEvent(db: Transaction<DatabaseSchema>, identity: MemberEventIdentity, input: AppendMemberEventInput): Promise<SseEnvelope> {
  const occurredAt = input.occurredAt ?? new Date();
  const expiresAt = input.expiresAt ?? new Date(occurredAt.getTime() + DEFAULT_RETENTION_MS);
  const validated = parseOrThrow(SseEnvelopeSchema, {
    schemaVersion: 1, eventId: '1', eventType: input.eventType, occurredAt: occurredAt.toISOString(),
    ...('conversationId' in input && input.conversationId ? { conversationId: input.conversationId } : {}),
    ...('entityVersion' in input && input.entityVersion ? { entityVersion: input.entityVersion } : {}),
    payload: input.payload,
  });
  await db.insertInto('member_event_streams').values({ household_id: identity.householdId, member_id: identity.memberId })
    .onConflict(conflict => conflict.columns(['household_id', 'member_id']).doNothing()).execute();
  const stream = await db.selectFrom('member_event_streams').select('last_event_id')
    .where('household_id', '=', identity.householdId).where('member_id', '=', identity.memberId).forUpdate().executeTakeFirstOrThrow();
  const eventId = (BigInt(stream.last_event_id) + 1n).toString();
  const inserted = await db.insertInto('member_events').values({
    event_id: eventId, household_id: identity.householdId, member_id: identity.memberId, event_type: validated.eventType,
    conversation_id: validated.conversationId ?? null, entity_version: validated.entityVersion ?? null,
    schema_version: 1, payload_json: validated.payload as JsonValue, occurred_at: occurredAt, expires_at: expiresAt,
    target_connection_id: input.targetConnectionId ?? null,
  }).returningAll().executeTakeFirstOrThrow();
  await db.updateTable('member_event_streams').set({ last_event_id: inserted.event_id, updated_at: occurredAt })
    .where('household_id', '=', identity.householdId).where('member_id', '=', identity.memberId).execute();
  await sql`SELECT pg_notify(${MEMBER_EVENT_CHANNEL}, ${MEMBER_EVENT_WAKEUP})`.execute(db);
  return eventOf(inserted);
}

function eventOf(row: {
  event_id: string; event_type: string; occurred_at: Date; conversation_id: string | null;
  entity_version: string | null; payload_json: JsonValue;
}): SseEnvelope {
  return parseOrThrow(SseEnvelopeSchema, {
    schemaVersion: 1,
    eventId: row.event_id,
    eventType: row.event_type,
    occurredAt: row.occurred_at.toISOString(),
    ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
    ...(row.entity_version ? { entityVersion: row.entity_version } : {}),
    payload: row.payload_json,
  }) as SseEnvelope;
}

function cursor(value: string): bigint | undefined {
  if (!/^(0|[1-9][0-9]{0,18})$/.test(value)) return undefined;
  const parsed = BigInt(value);
  return parsed <= 9_223_372_036_854_775_807n ? parsed : undefined;
}

/** Public recovery cursors exclude expired and connection-private rows. */
export async function publicMemberEventWatermark(db: Kysely<DatabaseSchema> | Transaction<DatabaseSchema>, identity: MemberEventIdentity, now: Date): Promise<string> {
  const row = await db.selectFrom('member_events').select(db.fn.max<string>('event_id').as('event_id'))
    .where('household_id', '=', identity.householdId).where('member_id', '=', identity.memberId)
    .where('target_connection_id', 'is', null).where('expires_at', '>', now).executeTakeFirst();
  return row?.event_id ?? '0';
}

export function createMemberEventStore(db: Kysely<DatabaseSchema>) {
  return {
    async append(identity: MemberEventIdentity, input: AppendMemberEventInput) {
      return db.transaction().execute(tx => appendMemberEvent(tx, identity, input));
    },
    async internalWatermark(identity: MemberEventIdentity): Promise<string> {
      const row = await db.selectFrom('member_event_streams').select('last_event_id')
        .where('household_id', '=', identity.householdId).where('member_id', '=', identity.memberId).executeTakeFirst();
      return row?.last_event_id ?? '0';
    },
    async watermark(identity: MemberEventIdentity, now = new Date()): Promise<string> {
      return publicMemberEventWatermark(db, identity, now);
    },
    async replay(identity: MemberEventIdentity, options: { afterEventId?: string; afterScanEventId?: string; limit: number; now?: Date; connectionId?: string }): Promise<ReplayResult> {
      const now = options.now ?? new Date();
      const [scanWatermark,watermark] = await Promise.all([this.internalWatermark(identity),this.watermark(identity,now)]);
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100) return { kind: 'resync_required', reason: 'cursor_invalid', watermark };
      const afterText = options.afterScanEventId??options.afterEventId;
      if (!afterText) {
        const rows = await db.selectFrom('member_events').selectAll()
          .where('household_id', '=', identity.householdId).where('member_id', '=', identity.memberId)
          .where('event_id','<=',scanWatermark).orderBy('event_id').limit(options.limit).execute();
        return { kind: 'events', events: rows.filter(row=>row.expires_at>now&&(row.target_connection_id===null||row.target_connection_id===options.connectionId)).map(eventOf), watermark, scanWatermark, nextCursor: rows.at(-1)?.event_id ?? scanWatermark };
      }
      const after = cursor(afterText);
      if (after === undefined || after > BigInt(scanWatermark)) return { kind: 'resync_required', reason: 'cursor_invalid', watermark };
      if(options.afterScanEventId===undefined&&after!==0n){
        const cursorRow = await db.selectFrom('member_events').select(['expires_at','target_connection_id'])
          .where('household_id', '=', identity.householdId).where('member_id', '=', identity.memberId).where('event_id', '=', afterText).executeTakeFirst();
        if(cursorRow?.target_connection_id!==null&&cursorRow?.target_connection_id!==options.connectionId)return {kind:'resync_required',reason:'cursor_invalid',watermark};
        if (!cursorRow || cursorRow.expires_at <= now) return { kind: 'resync_required', reason: 'cursor_expired', watermark };
      }
      const rows = await db.selectFrom('member_events').selectAll()
        .where('household_id', '=', identity.householdId).where('member_id', '=', identity.memberId)
        .where('event_id', '>', afterText).where('event_id','<=',scanWatermark).orderBy('event_id').limit(options.limit).execute();
      return { kind: 'events', events: rows.filter(row=>row.expires_at>now&&(row.target_connection_id===null||row.target_connection_id===options.connectionId)).map(eventOf), watermark, scanWatermark, nextCursor: rows.at(-1)?.event_id ?? afterText };
    },
  };
}

export type MemberEventStore = ReturnType<typeof createMemberEventStore>;
