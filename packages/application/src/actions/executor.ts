import { ActionProposalSchema, ExecutionReceiptSchema, type ActionProposal, type ExecutionReceipt } from '../../../contracts/src/actions';
import { parseOrThrow } from '../../../contracts/src/common';
import { MODEL_TURN_PROTOCOL, parseModelTurnOutput } from '../../../contracts/src/model-turn';
import { fingerprint, type ServiceDependencies } from '../ports/context';
import { references, type AgentRunStore, type RunIdentity, type TrustedRunContext } from '../agent/types';
import { protocolError, resolveReferences } from '../agent/references';
import { createActionRegistry } from './registry';

export class ActionExecutor {
  constructor(private readonly dependencies: { services(run: RunIdentity): ServiceDependencies } & Pick<AgentRunStore, 'actionStarted' | 'actionFinished'>) {}
  async executeBatch(run: TrustedRunContext, input: readonly ActionProposal[]): Promise<ExecutionReceipt[]> {
    await run.assertCurrent();
    const parsed = parseModelTurnOutput({ protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: input }, references(run));
    if (parsed.kind !== 'action_proposals') throw protocolError('ACTION_OUTPUT_INVALID');
    const registry = createActionRegistry(this.dependencies.services(run));
    // Validate the whole batch before the first write.
    const commands = parsed.proposals.map(proposal => {
      if (!run.allowedActions.has(proposal.action) || !registry.has(proposal.action)) throw protocolError('ACTION_NOT_ALLOWED');
      const resolved = parseOrThrow(ActionProposalSchema, resolveReferences(proposal, run));
      const idempotencyKey = fingerprint({ householdId: run.householdId, runId: run.runId, proposal: resolved });
      return { proposal: resolved, idempotencyKey, conversationId: run.conversationId, sourceMessageId: run.triggerMessageId, runId: run.runId };
    });
    const receipts: ExecutionReceipt[] = [];
    for (const command of commands) {
      await run.assertCurrent();
      const executionId = await this.dependencies.actionStarted?.(run, command);
      if (executionId) run.actionExecutionId = executionId;
      const result = parseOrThrow(ExecutionReceiptSchema, await registry.get(command.proposal.action)!.execute(run.actor, command));
      if (run.actionExecutionId) await this.dependencies.actionFinished?.(run, run.actionExecutionId, result);
      const key = fingerprint(result.receiptRef).slice(0, 24);
      const ref = `receipt-${key}`;
      const receipt: ExecutionReceipt = { ...result, receiptRef: ref };
      if (result.result?.objectRef) {
        const objectRef = `object-${key}`;
        run.targetRefs.set(objectRef, result.result.objectRef);
        receipt.result = { ...result.result, objectRef };
      }
      if (result.confirmation) {
        const confirmationRef = `confirmation-${key}`;
        run.confirmationRefs.set(confirmationRef, result.confirmation.confirmationRef);
        run.confirmationActionTypes.set(confirmationRef, command.proposal.action);
        receipt.confirmation = { ...result.confirmation, confirmationRef };
      }
      // Raw exception text is never part of a model-visible receipt.
      if (receipt.error) receipt.error = { code: receipt.error.code, category: receipt.error.category, retryable: receipt.error.retryable, userMessage: '操作未完成，请检查输入或稍后再试。' };
      receipts.push(receipt);
      const index = run.receipts.findIndex(item => item.receiptRef === ref);
      if (index < 0) run.receipts.push(receipt); else run.receipts[index] = receipt;
    }
    return receipts;
  }
  /** Both natural-language and button callers enter this same executor/service boundary. */
  async resolveConfirmation(run: TrustedRunContext, proposal: Extract<ActionProposal, { action: 'confirmation.resolve' }>, origin: 'natural_language' | 'button') {
    if (origin !== 'natural_language' && origin !== 'button') throw protocolError('CONFIRMATION_ORIGIN_INVALID');
    return this.executeBatch(run, [proposal]);
  }
}
