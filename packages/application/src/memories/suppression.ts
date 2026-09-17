import type { JsonValue } from '../../../contracts/src/common';
import { reject } from '../../../domain/src';
import { all, fingerprint, type CommandContext } from '../ports/context';
export interface SuppressionScope {
  memberIds: readonly string[];
  sourceIds: readonly string[];
  memoryType: string;
  content: JsonValue;
  scope: JsonValue;
  memoryId?: string;
}
async function keys(context: CommandContext, input: SuppressionScope) {
  const sources = await Promise.all([...new Set(input.sourceIds)].map(async (id) => {
    const source = await context.repositories.sourceItems.findByIdIncludingHistory(context.actor.householdId, id);
    if (!source) return reject('SOURCE_NOT_AVAILABLE', 'permission');
    return { id: source.id, range: source.locationJson };
  }));
  return input.memberIds.flatMap((memberId) => sources.map((source) => ({ memberId, sourceFingerprint: fingerprint({ source, memberId, memoryType: input.memoryType, scope: input.scope, content: input.content }) })));
}
/** Fingerprint each immutable source independently: adding an unrelated source cannot revive a withdrawn extraction. */
export async function assertNotSuppressed(context: CommandContext, input: SuppressionScope): Promise<void> {
  const existing = await all(context.repositories.memorySuppressions, context.actor.householdId);
  for (const key of await keys(context, input)) {
    if (existing.some((row) => row.memberId === key.memberId && row.memoryType === input.memoryType && row.sourceFingerprint === key.sourceFingerprint)) reject('SOURCE_CONTENT_SUPPRESSED');
  }
}
export async function addSuppressions(context: CommandContext, input: SuppressionScope, reason: string): Promise<void> {
  const r = context.repositories, home = context.actor.householdId;
  const existing = await all(r.memorySuppressions, home);
  for (const key of await keys(context, input)) {
    if (!existing.some((row) => row.memberId === key.memberId && row.memoryType === input.memoryType && row.sourceFingerprint === key.sourceFingerprint)) {
      await r.memorySuppressions.create(home, { ...key, memoryType: input.memoryType, memoryId: input.memoryId ?? null, reason });
    }
  }
}
