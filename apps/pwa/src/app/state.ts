import type { Static } from '@sinclair/typebox';
import { CurrentConversationStateSchema, type SseEnvelope } from '@home-health/contracts';

type CurrentConversationState = Static<typeof CurrentConversationStateSchema>;

type MutableEntity = { id: string; entityVersion: string };
type Run = CurrentConversationState['activeRuns'][number];
type Attachment = CurrentConversationState['attachments'][number];
type Confirmation = CurrentConversationState['confirmations'][number];

export type PwaStateView = Readonly<{
  conversation?: CurrentConversationState['conversation'];
  activeRuns: readonly Run[];
  attachments: readonly Attachment[];
  confirmations: readonly Confirmation[];
  resyncRequired: boolean;
}>;

const newer = (next: string, current: string | undefined) => current === undefined || BigInt(next) > BigInt(current);

export function createPwaState() {
  let conversation: CurrentConversationState['conversation'] | undefined;
  const activeRuns = new Map<string, Run>();
  const attachments = new Map<string, Attachment>();
  const confirmations = new Map<string, Confirmation>();
  let resyncRequired = false;
  let cursor: string | undefined;
  const seen = new Set<string>();

  const acceptCursor = (eventId: string) => {
    seen.add(eventId);
    if (seen.size > 1_000) seen.delete(seen.values().next().value as string);
    if (cursor === undefined || BigInt(eventId) > BigInt(cursor)) cursor = eventId;
  };
  const merge = <T extends MutableEntity>(target: Map<string, T>, values: readonly T[]) => {
    for (const value of values) if (newer(value.entityVersion, target.get(value.id)?.entityVersion)) target.set(value.id, value);
  };

  return {
    applySnapshot(snapshot: CurrentConversationState): void {
      if (!conversation || newer(snapshot.conversation.processingVersion, conversation.processingVersion)) conversation = snapshot.conversation;
      merge(activeRuns, snapshot.activeRuns);
      merge(attachments, snapshot.attachments);
      merge(confirmations, snapshot.confirmations);
      if (cursor === undefined || BigInt(snapshot.conversation.eventWatermark) > BigInt(cursor)) cursor = snapshot.conversation.eventWatermark;
      resyncRequired = false;
    },
    applyEvent(event: SseEnvelope): { applied: boolean; resyncRequired: boolean } {
      if (seen.has(event.eventId)) return { applied: false, resyncRequired };
      acceptCursor(event.eventId);
      if (event.eventType === 'reminder_changed') return { applied: false, resyncRequired };
      if (event.eventType === 'resync_required') { resyncRequired = true; return { applied: true, resyncRequired }; }
      if (event.eventType === 'agent_run_progress') {
        const existing = activeRuns.get(event.payload.runId);
        if (existing && !newer(event.entityVersion, existing.entityVersion)) return { applied: false, resyncRequired };
        if (existing) activeRuns.set(existing.id, { ...existing, status: event.payload.status, entityVersion: event.entityVersion });
      } else if (event.eventType === 'attachment_progress') {
        const existing = attachments.get(event.payload.attachmentId);
        if (existing && !newer(event.entityVersion, existing.entityVersion)) return { applied: false, resyncRequired };
        if (existing) attachments.set(existing.id, { ...existing, processingState: event.payload.status, entityVersion: event.entityVersion });
      } else if (event.eventType === 'confirmation_changed') {
        const existing = confirmations.get(event.payload.confirmationId);
        if (existing && !newer(event.entityVersion, existing.entityVersion)) return { applied: false, resyncRequired };
        if (existing) confirmations.set(existing.id, { ...existing, status: event.payload.status, entityVersion: event.entityVersion });
      }
      return { applied: true, resyncRequired };
    },
    lastEventId(): string | undefined { return cursor; },
    view(): PwaStateView {
      return { ...(conversation === undefined ? {} : { conversation }), activeRuns: [...activeRuns.values()], attachments: [...attachments.values()], confirmations: [...confirmations.values()], resyncRequired };
    },
  };
}
