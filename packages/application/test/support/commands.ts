import type { ActionProposal } from '../../../contracts/src/actions';
import { ACTOR, IDS, newId, type FakeUnitOfWork } from './fake-unit-of-work';
export const time = { originalExpression: '今天上午九点', start: '2026-09-16T01:00:00.000Z', precision: 'instant' as const, timezone: 'Asia/Shanghai' };
export const memoryPayload = { relatedMemberRefs: [IDS.child], memoryKind: 'health_fact' as const, contentSchemaVersion: 1 as const, content: { fieldType: 'diet', text: '午餐吃了半碗米饭' }, sensitivity: 'ordinary' as const };
export const eventPayload = { relatedMemberRefs: [IDS.child], eventKind: 'daily_health' as const, occurredAt: time, eventState: 'occurred' as const, statementKind: 'family_report' as const, detailsSchemaVersion: 1 as const, details: { text: '今天食欲正常' } };
export const reminderPayload = { recipientMemberRef: IDS.actor, applicableMemberRefs: [IDS.child], content: '记录孩子的晚餐', schedule: { kind: 'once' as const, at: { ...time, start: '2026-09-16T10:00:00.000Z', originalExpression: '今天晚上六点' } }, timezone: 'Asia/Shanghai' };
export function command(proposal: Omit<ActionProposal, 'proposalKey' | 'actionVersion' | 'sourceRefs'>, idempotencyKey = 'test-action-1') {
  return {
    proposal: { ...structuredClone(proposal), proposalKey: idempotencyKey, actionVersion: 1, sourceRefs: [IDS.source] } as ActionProposal,
    idempotencyKey,
    conversationId: IDS.conversation,
    sourceMessageId: IDS.message as string,
    runId: IDS.run,
  };
}

/** A user response is a separate persisted message, never the extraction message. */
export function responseCommand(db: FakeUnitOfWork, proposal: Omit<ActionProposal, 'proposalKey' | 'actionVersion' | 'sourceRefs'>, idempotencyKey = newId()) {
  const messageId = newId(), sourceId = newId();
  const sequence = db.rows('messages').filter((row) => row.conversationId === IDS.conversation).reduce((max, row) => BigInt(row.sequenceNo) > max ? BigInt(row.sequenceNo) : max, 0n) + 1n;
  db.seed('messages', { id: messageId, householdId: ACTOR.householdId, conversationId: IDS.conversation, operatorMemberId: IDS.actor, role: 'user', sequenceNo: String(sequence), contentType: 'text', originalText: '虚构用户确认响应' });
  db.seed('source_items', { id: sourceId, householdId: ACTOR.householdId, sourceKind: 'message', messageId });
  return { ...command(proposal, idempotencyKey), sourceMessageId: messageId, proposal: { ...command(proposal, idempotencyKey).proposal, sourceRefs: [sourceId] } };
}
