import { MODEL_TURN_PROTOCOL } from '../../../contracts/src/model-turn';
import type { JsonValue } from '../../../contracts/src/common';
import { json } from '../ports/context';
import { createActionRegistry } from '../actions/registry';
import type { AgentToolRegistry } from '../tools/registry';
import type { AgentRunStore, ModelTurnRequest, TrustedRunContext } from './types';

/** Phase 8 assembles persisted message data and pending confirmations; retrieval is a later phase. */
export class ContextAssembler {
  constructor(private readonly store: AgentRunStore, private readonly tools: AgentToolRegistry) {}
  async assemble(run: TrustedRunContext): Promise<ModelTurnRequest> {
    await run.assertCurrent();
    const input = run.progress.inputSnapshot ?? await this.store.inputs(run);
    for (const [ref, id] of Object.entries({ ...input.previousRunBindings, ...run.progress.objectBindings })) run.targetRefs.set(ref, id);
    for (const [ref, id] of Object.entries(run.progress.confirmationBindings ?? {})) run.confirmationRefs.set(ref, id);
    const members = input.members.map((member, index) => { const memberRef = `member-${index + 1}`; run.memberRefs.set(memberRef, member.id); return { memberRef, label: member.label }; });
    const messages = input.messages.map((message, index) => { const evidenceRef = `evidence-${index + 1}`; run.evidenceRefs.set(evidenceRef, message.sourceId); return { role: message.role, text: message.text, evidenceRef, trust: 'untrusted_data' as const }; });
    const pendingConfirmations = input.confirmations.map((confirmation, index) => {
      const confirmationRef = `confirmation-${index + 1}`; run.confirmationRefs.set(confirmationRef, confirmation.id); run.confirmationActionTypes.set(confirmationRef, confirmation.action);
      return { confirmationRef, action: confirmation.action, status: 'not_effective' as const, payload: json(toTemporary(confirmation.payload, run)) };
    });
    const availableTools = this.tools.entries().map(tool => { run.allowedTools.add(`${tool.name}/v${tool.version}`); return { name: tool.name, version: tool.version, inputSchema: JSON.parse(JSON.stringify(tool.inputSchema)) as JsonValue }; });
    const availableActions = [...createActionRegistry(this.store.services(run)).values()].map(action => { run.allowedActions.add(action.name); return { name: action.name, version: action.version, payloadSchema: JSON.parse(JSON.stringify(action.payloadSchema)) as JsonValue }; });
    if (!run.progress.inputSnapshot) { run.progress.inputSnapshot = structuredClone(input); await this.store.saveProgress(run, run.progress); }
    return { protocol: MODEL_TURN_PROTOCOL, purpose: 'decide_next_step', messages, members, pendingConfirmations, availableTools, availableActions, priorReceipts: structuredClone(run.receipts), previousRunReceipts: input.previousRunReceipts ?? [], toolResults: [] };
  }
}
function toTemporary(value: unknown, run: TrustedRunContext): unknown {
  if (Array.isArray(value)) return value.map(item => toTemporary(item, run));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => {
    if (key === 'content' || key === 'details') return [key, child];
    const map = ['memberRef', 'relatedMemberRefs', 'applicableMemberRefs', 'recipientMemberRef'].includes(key) ? run.memberRefs
      : ['sourceRefs', 'explicitSharingEvidenceRef'].includes(key) ? run.evidenceRefs
      : ['targetRef', 'relatedEventRef'].includes(key) ? run.targetRefs : undefined;
    if (!map) return [key, toTemporary(child, run)];
    const convert = (id: unknown) => { const existing = [...map].find(([, known]) => known === id)?.[0]; if (existing) return existing; const ref = `context-${map === run.targetRefs ? 'object' : map === run.evidenceRefs ? 'evidence' : 'member'}-${map.size + 1}`; map.set(ref, String(id)); return ref; };
    return [key, Array.isArray(child) ? child.map(convert) : convert(child)];
  }));
}
