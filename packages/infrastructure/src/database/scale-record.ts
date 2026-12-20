import type { Transaction } from 'kysely';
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
