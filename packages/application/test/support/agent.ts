import { ACTOR, IDS } from './fake-unit-of-work';
import { eventPayload } from './commands';
import type { TrustedRunContext } from '../../src/agent/types';
export function runContext(): TrustedRunContext {
  return { householdId: IDS.household, runId: IDS.run, conversationId: IDS.conversation, processingVersion: '1', status: 'queued', actor: ACTOR, triggerMessageId: IDS.message, progress: { receipts: [] }, signal: new AbortController().signal, deadlineAt: new Date('2099-01-01'), memberRefs: new Map([['child', IDS.child], ['self', IDS.actor]]), evidenceRefs: new Map([['source', IDS.source]]), urlRefs:new Map(), targetRefs: new Map(), confirmationRefs: new Map(), confirmationActionTypes: new Map(), receipts: [], allowedTools: new Set(['test.read/v1']), allowedActions: new Set(['health_event.record', 'confirmation.resolve']), assertCurrent: async () => {} };
}
export const proposal = () => ({ proposalKey: 'record', action: 'health_event.record' as const, actionVersion: 1 as const, sourceRefs: ['source'], payload: { ...eventPayload, relatedMemberRefs: ['child'] } });
