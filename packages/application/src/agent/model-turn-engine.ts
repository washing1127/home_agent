import { Type } from '@sinclair/typebox';
import { JsonValueRef, StrictObject } from '../../../contracts/src/common';
import { SafeError } from '../../../contracts/src/errors';
import { parseModelTurnOutput } from '../../../contracts/src/model-turn';
import { ProviderRouter } from '../providers/router';
import type { ModelProvider, ModelRequest, ModelResponse } from '../providers/types';
import { references, type ModelEngine, type ModelTurnRequest, type ReplyStream, type TrustedRunContext } from './types';
import { protocolError } from './references';
import { assembleHarnessTurn, type HarnessTurn } from './prompt-assembler';
import { decisionReminders } from './turn-reminders';
const RequestSchema = StrictObject({
  dialogue: Type.Optional(Type.Array(Type.Union([
    StrictObject({
      role: Type.Union([Type.Literal('user'), Type.Literal('assistant')]),
      content: Type.String({maxLength:4_000_000}),
    }),
    StrictObject({ role: Type.Literal('system'), content: Type.Union(Object.values(decisionReminders).map(value => Type.Literal(value))) }),
  ]), {minItems: 2})),
  input: Type.String({ maxLength: 4_000_000 }), systemPrompt: Type.Optional(Type.String({ maxLength: 65_536 })), operation: Type.Union([Type.Literal('decide_next_step'), Type.Literal('compose_final_response')]) });
const ResponseSchema = StrictObject({ output: Type.String({ maxLength: 262_144 }), structured: Type.Optional(JsonValueRef) });
/** Complete buffering is the safe fallback for the existing non-streaming Provider contract. */
export interface ModelCallAudit { begin(run: TrustedRunContext, providerCallId: string, turn: number): Promise<string>; finish(run: TrustedRunContext, id: string, outputType: string, reason: string): Promise<void> }
export class ModelTurnEngine implements ModelEngine {
  constructor(private readonly router: ProviderRouter, public audit: ModelCallAudit, private readonly options: { onHarnessAssembled?: (metadata: { profileVersion: string; sha256: string; report: HarnessTurn['report']; estimatedInputTokens: number }) => void } = {}) {}
  async invoke(run: TrustedRunContext, request: ModelTurnRequest, turn: number, _stream?: ReplyStream, auditRawOutput?: (value: unknown) => Promise<void>) {
    await run.assertCurrent();
    const harness = run.progress.harness;
    const assembled = harness ? assembleHarnessTurn(harness.profile, request.purpose === 'compose_final_response' ? 'finalResponse' : 'decision', request) : undefined;
    if (assembled) run.harnessCoverage = assembled.report;
    if (harness && assembled) this.options.onHarnessAssembled?.({ profileVersion: harness.profileVersion, sha256: harness.sha256, report: assembled.report, estimatedInputTokens: assembled.estimatedInputTokens });
    const result = await this.router.execute<ModelResponse>({ providerType: 'model', request: { input: assembled?.messages[1].content ?? JSON.stringify(request), ...(assembled ? { systemPrompt: assembled.messages[0].content, ...(assembled.dialogue ? {dialogue: assembled.dialogue} : {}) } : {}), operation: request.purpose }, requestSchema: RequestSchema, responseSchema: ResponseSchema,
      context: { householdId: run.householdId, runId: run.runId, configSnapshotId: this.router.dependencies.registry.snapshotId, purpose: request.purpose, idempotencyKey: `${run.runId}:model:${turn}`, deadlineAt: run.deadlineAt.toISOString(), signal: run.signal, trace: { requestId: run.runId } },
      invoke: async (provider, validated, _attempt, _signal, context) => {
        await run.assertCurrent();
        const model = provider as ModelProvider;
        if (model.providerType !== 'model' || typeof model.decideNextStep !== 'function' || typeof model.composeFinalResponse !== 'function') throw protocolError('MODEL_PROVIDER_INVALID');
        const callId = await this.audit.begin(run, context.providerCallId, turn);
        run.progress.modelCallId = callId;
        try {
          const result = await (request.purpose === 'decide_next_step' ? model.decideNextStep(validated as ModelRequest, context) : model.composeFinalResponse(validated as ModelRequest, context));
          let kind = 'invalid';
          if (result.ok) { try { kind = parseModelTurnOutput(result.value.structured ?? JSON.parse(result.value.output) as unknown, references(run)).kind; } catch { /* Invalid structured output remains auditable. */ } }
          if (callId) await this.audit!.finish(run, callId, kind, run.signal.aborted ? 'superseded' : result.ok ? 'completed' : 'provider_failed');
          return result;
        } catch (error) { if (callId) await this.audit!.finish(run, callId, 'invalid', run.signal.aborted ? 'superseded' : 'provider_failed'); throw error; }
      },
    });
    await run.assertCurrent();
    if (!result.ok) throw new SafeError({ code: result.error.code, category: result.error.category === 'cancelled' ? 'cancelled' : 'provider', retryable: result.error.retryable, userMessage: '模型服务暂时未能完成处理。' });
    let value: unknown;
    try { value = result.value.structured ?? JSON.parse(result.value.output) as unknown; } catch { throw protocolError('MODEL_JSON_INVALID'); }
    await auditRawOutput?.(value);
    let output;
    try { output = parseModelTurnOutput(value, references(run)); } catch { throw protocolError('MODEL_OUTPUT_INVALID'); }
    if (request.purpose === 'compose_final_response' && output.kind !== 'final_response') throw protocolError('FINAL_RESPONSE_REQUIRED');
    if (output.kind === 'tool_requests' && output.requests.some(tool => !run.allowedTools.has(`${tool.tool}/v${tool.toolVersion}`))) throw protocolError('TOOL_NOT_ALLOWED');
    if (output.kind === 'action_proposals' && output.proposals.some(action => !run.allowedActions.has(action.action))) throw protocolError('ACTION_NOT_ALLOWED');
    return output;
  }
}
