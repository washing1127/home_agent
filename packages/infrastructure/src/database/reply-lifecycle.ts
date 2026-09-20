import type { Transaction } from 'kysely';
import type { DatabaseSchema } from './schema';
import { appendMemberEvent } from './event-store';

type TerminationReason = 'newer_message' | 'validation_failed' | 'run_failed' | 'run_cancelled';
/** The caller holds the conversation/run locks. Termination and its event share the run transaction. */
export async function supersedeVisibleReply(tx: Transaction<DatabaseSchema>, householdId: string, runId: string, reason: TerminationReason): Promise<void> {
  const stream = await tx.selectFrom('reply_streams').selectAll()
    .where('household_id', '=', householdId).where('run_id', '=', runId).where('status', '=', 'started').forUpdate().executeTakeFirst();
  if (!stream) return;
  const message = await tx.updateTable('messages').set({ assistant_status: 'superseded' })
    .where('household_id', '=', householdId).where('id', '=', stream.message_id).where('assistant_status', '=', 'draft')
    .returning('assistant_visible').executeTakeFirst();
  await tx.updateTable('reply_streams').set({ status: 'superseded', superseded_at: new Date() })
    .where('household_id', '=', householdId).where('id', '=', stream.id).execute();
  if (message?.assistant_visible) await appendMemberEvent(tx, { householdId, memberId: stream.member_id }, {
    eventType: 'reply_superseded', conversationId: stream.conversation_id, entityVersion: (stream.chunk_count + 2).toString(),
    payload: { runId, streamId: stream.id, reason },
  });
}
