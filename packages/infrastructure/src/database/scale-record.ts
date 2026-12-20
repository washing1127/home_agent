import { sql, type Kysely, type Transaction } from 'kysely';
import type { RunSnapshot, ScaleReading } from '../../../application/src/agent/types';
import { v7 } from 'uuid';
import { createHealthEventService } from '../../../application/src/health-events/service';
import { parseOrThrow, SafeError, UUIDSchema } from '../../../contracts/src';
import { appendMemberEvent } from './event-store';
import { createRepositories } from './repositories';
import type { DatabaseSchema } from './schema';

const device = 'Welland FG2508WB';
export const SCALE_MESSAGE_PREFIX = 'scale-weight:';

type ScaleWeight = Readonly<{
  householdId: string;
  operatorMemberId: string;
  subjectId: string;
  requestId: string;
  grams: number;
  measuredAt: Date;
}>;

/** The caller locks and validates the live request. All writes share its transaction. */
export async function recordScaleWeight(tx: Transaction<DatabaseSchema>, input: ScaleWeight): Promise<void> {
  const { householdId, operatorMemberId, subjectId, grams, requestId } = input;
  parseOrThrow(UUIDSchema, requestId);
  if (!Number.isSafeInteger(grams) || grams <= 0 || !Number.isFinite(input.measuredAt.getTime())) {
    throw new SafeError({ code: 'VALIDATION_ERROR', category: 'validation', retryable: false, userMessage: '称重读数无效。' });
  }
  const measuredAt = input.measuredAt.toISOString();
  const value = grams / 1000;
  const key = SCALE_MESSAGE_PREFIX + requestId;
  const repositories = createRepositories(tx);
  const actor = await tx.selectFrom('members as m').innerJoin('households as h', 'h.id', 'm.household_id')
    .select(['m.role', 'h.default_timezone as timezone'])
    .where('h.id', '=', householdId).where('h.status', '=', 'active').where('m.id', '=', operatorMemberId)
    .executeTakeFirstOrThrow();
  const subject = await tx.selectFrom('members').select('display_name').where('household_id', '=', householdId)
    .where('id', '=', subjectId).where('status', '=', 'active').executeTakeFirstOrThrow();
  const conversation = await tx.selectFrom('conversations').select(['id', 'next_sequence'])
    .where('household_id', '=', householdId).where('owner_member_id', '=', operatorMemberId)
    .forUpdate().executeTakeFirstOrThrow();

  // Reuse the same evidence on replay so the service can compare the full request fingerprint.
  const previous = await tx.selectFrom('messages as m').innerJoin('source_items as s', 's.message_id', 'm.id')
    .select(['m.id as messageId', 's.id as sourceId'])
    .where('m.household_id', '=', householdId).where('m.conversation_id', '=', conversation.id)
    .where('m.submitted_via_session_id', 'is', null).where('m.client_message_key', '=', key)
    .where('s.source_kind', '=', 'message').executeTakeFirst();
  const messageId = previous?.messageId ?? v7();
  const sourceId = previous?.sourceId ?? v7();
  if (!previous) {
    await repositories.messages.create(householdId, {
      conversationId: conversation.id, sequenceNo: conversation.next_sequence, role: 'user', operatorMemberId,
      contentType: 'text', originalText: `沃莱 A1 实测，${subject.display_name}的体重为 ${value} 公斤。`,
      clientMessageKey: key, submittedViaSessionId: null,
    }, messageId);
    await repositories.sourceItems.create(householdId, {
      sourceKind: 'message', messageId, locationJson: { device, measuredAt },
    }, sourceId);
  }

  const service = createHealthEventService({
    unitOfWork: work => work(repositories), newId: v7, now: () => new Date(), directRecording: true,
  });
  const receipt = await service.execute({ householdId, operatorMemberId, ...actor }, {
    idempotencyKey: key, conversationId: conversation.id, sourceMessageId: messageId, runId: requestId,
    proposal: {
      proposalKey: key, action: 'health_event.record', actionVersion: 1, sourceRefs: [sourceId],
      payload: {
        relatedMemberRefs: [subjectId], eventKind: 'measurement', eventState: 'occurred', statementKind: 'external_data',
        occurredAt: { start: measuredAt, precision: 'instant', originalExpression: measuredAt, timezone: actor.timezone },
        detailsSchemaVersion: 1, details: { metric: 'weight', unit: 'kg', value, device },
      },
    },
  });
  if (receipt.status !== 'succeeded') {
    throw new SafeError(receipt.error ?? {
      code: 'SCALE_RECORD_FAILED', category: 'internal', retryable: true, userMessage: '称重结果未保存，请重试。',
    });
  }
  if (previous) return;
  await repositories.conversations.update(householdId, conversation.id, {
    nextSequence: (BigInt(conversation.next_sequence) + 1n).toString(), lastMessageAt: new Date(),
  });
  await appendMemberEvent(tx, { householdId, memberId: operatorMemberId }, {
    eventType: 'message_saved', conversationId: conversation.id, payload: { messageId },
  });
}

// Pick the preceding chat item before checking its origin. An intervening turn or a
// withdrawn measurement must never cause a search backwards for a different weight.
export async function previousScaleReading(db: Kysely<DatabaseSchema>, run: RunSnapshot): Promise<ScaleReading | undefined> {
  const {householdId, conversationId, triggerMessageId, actor} = run;
  const {rows} = await sql<{subjectId:string|null; name:string|null; measuredAt:Date|null; kg:unknown}>`
    WITH previous AS (
      SELECT m.id, m.role, m.operator_member_id, m.client_message_key, m.submitted_via_session_id
      FROM messages m JOIN messages trigger ON trigger.id=${triggerMessageId}
        AND m.household_id=trigger.household_id AND m.conversation_id=trigger.conversation_id
      WHERE m.household_id=${householdId} AND m.conversation_id=${conversationId}
        AND m.sequence_no<trigger.sequence_no AND (m.role='user' OR m.assistant_visible)
      ORDER BY m.sequence_no DESC LIMIT 1
    )
    SELECT person.id AS "subjectId", person.display_name AS name,
      e.occurred_start_at AS "measuredAt", e.event_data_json->'value' AS kg
    FROM previous m
    LEFT JOIN source_items s ON s.message_id=m.id AND s.household_id=${householdId} AND s.source_kind='message'
    LEFT JOIN health_event_revisions r ON r.source_item_id=s.id AND r.household_id=s.household_id AND r.revision_no=1
    LEFT JOIN health_events e ON e.id=r.health_event_id AND e.household_id=r.household_id
      AND e.recorded_by_member_id=m.operator_member_id AND e.confirmation_status='effective'
      AND e.event_state='occurred' AND e.superseded_by_event_id IS NULL AND e.event_kind='measurement'
      AND e.event_data_json->>'metric'='weight' AND e.event_data_json->>'unit'='kg'
    LEFT JOIN health_event_members hm ON hm.health_event_id=e.id AND hm.household_id=e.household_id
      AND hm.relation_kind='subject'
    LEFT JOIN members person ON person.id=hm.member_id AND person.household_id=hm.household_id AND person.status='active'
    WHERE m.role='user' AND m.operator_member_id=${actor.operatorMemberId}
      AND m.submitted_via_session_id IS NULL AND m.client_message_key LIKE ${SCALE_MESSAGE_PREFIX+'%'}
    LIMIT 2
  `.execute(db);
  const row=rows[0];
  if (!row) return undefined;
  if (rows.length!==1 || !row.subjectId || !row.name || !(row.measuredAt instanceof Date) ||
      !Number.isFinite(row.measuredAt.getTime()) || typeof row.kg!=='number' || !Number.isFinite(row.kg) || row.kg<=0) {
    return {status:'unavailable'};
  }
  return {status:'effective',subjectId:row.subjectId,name:row.name,kg:row.kg,measuredAt:row.measuredAt.toISOString()};
}
