import { boundedAwait } from '../agent/cancellation';
import { SafeError } from '../../../contracts/src/errors';
import { parseOrThrow, type JsonValue } from '../../../contracts/src/common';
import { MODEL_TURN_PROTOCOL, parseModelTurnOutput } from '../../../contracts/src/model-turn';
import { ToolExecutionResultSchema, type ToolExecutionResult, type ToolRequest } from '../../../contracts/src/tools';
import { references, type AgentRunStore, type TrustedRunContext } from '../agent/types';
import { protocolError, resolveReferences } from '../agent/references';
import { fingerprint } from '../ports/context';
import type { AgentToolRegistry } from './registry';

export class ToolExecutor {
  readonly #reused = new WeakMap<TrustedRunContext, Set<string>>();
  readonly #cache = new WeakMap<TrustedRunContext, Map<string, ToolExecutionResult>>();
  constructor(private readonly registry: AgentToolRegistry, private readonly limits = { maxBatch: 8, maxTotal: 32, maxResultBytes: 32_000 }, private readonly audit?: Pick<AgentRunStore, 'toolStarted' | 'toolFinished'>) {}
  async executeBatch(run: TrustedRunContext, requests: readonly ToolRequest[]): Promise<ToolExecutionResult[]> {
    await run.assertCurrent();
    parseModelTurnOutput({ protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'tool_requests', requests }, references(run));
    if (requests.length > this.limits.maxBatch) throw protocolError('TOOL_BUDGET_EXCEEDED');
    const cache = this.#cache.get(run) ?? new Map<string, ToolExecutionResult>(); this.#cache.set(run, cache);
    const pending = new Map(requests.map(request => [request.requestKey, request]));
    const ordered: ToolRequest[] = [], resolved = new Set<string>();
    while (pending.size) {
      const ready = [...pending.values()].filter(request => (request.dependsOn ?? []).every(key => resolved.has(key)));
      if (!ready.length) throw protocolError('TOOL_DEPENDENCY_INVALID');
      for (const request of ready) { pending.delete(request.requestKey); resolved.add(request.requestKey); ordered.push(request); }
    }
    const prepared = ordered.map(request => {
      const tool = this.registry.get(request.tool, request.toolVersion);
      if (!tool || !run.allowedTools.has(`${request.tool}/v${request.toolVersion}`)) throw protocolError('TOOL_NOT_ALLOWED');
      return { request, tool, input: resolveReferences(parseOrThrow(tool.inputSchema, request.arguments), run) };
    });
    const results: ToolExecutionResult[] = [];
    for (const { request, tool, input } of prepared) {
      await run.assertCurrent();
      const key = fingerprint({ tool: request.tool, version: request.toolVersion, input });
      const cached = cache.get(key);
      const previous = cached && (!cached.validUntil || Date.parse(cached.validUntil) > Date.now()) ? cached : undefined;
      if (previous) {
        const reused = this.#reused.get(run) ?? new Set<string>(); this.#reused.set(run, reused);
        if (reused.has(key)) throw protocolError('TOOL_LOOP_DETECTED');
        reused.add(key);
        const id = await this.audit?.toolStarted?.(run, request, true);
        const result = { ...previous, requestKey: request.requestKey };
        if (id) await this.audit?.toolFinished?.(run, id, result, true);
        results.push(result); continue;
      }
      if ((run.progress.toolAttempts ?? 0) >= this.limits.maxTotal) throw protocolError('TOOL_BUDGET_EXCEEDED');
      run.progress.toolAttempts = (run.progress.toolAttempts ?? 0) + 1;
      const id = await this.audit?.toolStarted?.(run, request, false);
      const base = { schemaVersion: 1 as const, requestKey: request.requestKey, toolCallRef: `tool-${key.slice(0, 24)}`, retrievedAt: new Date().toISOString(), evidenceRefs: [] as string[] };
      let result: ToolExecutionResult;
      let interruption: unknown;
      try {
        if ((request.dependsOn ?? []).some(dependency => results.find(item => item.requestKey === dependency)?.status !== 'succeeded')) throw protocolError('TOOL_DEPENDENCY_FAILED');
        // No repositories, application commands or mutable run state are handed to tools.
        const output = await boundedAwait(tool.execute(input, Object.freeze({ householdId: run.householdId, operatorMemberId: run.actor.operatorMemberId, signal: run.signal, deadlineAt: run.deadlineAt,resolveUrlRef:(ref:string)=>{const value=run.urlRefs?.get(ref);if(!value)throw protocolError('URL_REFERENCE_INVALID');return value;} })), run.signal, run.deadlineAt);
        await run.assertCurrent();
        const data = parseOrThrow(tool.outputSchema, output.data) as JsonValue;
        if (Buffer.byteLength(JSON.stringify(data)) > this.limits.maxResultBytes || output.evidenceRefs.some(ref => !run.evidenceRefs.has(ref))) throw protocolError('TOOL_RESULT_INVALID');
        const evidenceRefs=[...output.evidenceRefs];if(id){run.evidenceRefs.set(base.toolCallRef,id);run.progress.toolEvidenceBindings={...(run.progress.toolEvidenceBindings??{}),[base.toolCallRef]:id};evidenceRefs.push(base.toolCallRef);}
        result = parseOrThrow(ToolExecutionResultSchema, { ...base, status: 'succeeded', data, evidenceRefs, ...(output.validUntil ? { validUntil: output.validUntil } : {}) });
      } catch (error) {
        if (error instanceof SafeError && ['RUN_TIMEOUT', 'RUN_CANCELLED', 'RUN_SUPERSEDED', 'STALE_TASK_LEASE'].includes(error.code)) {
          interruption = error;
          result = { ...base, status: error.code === 'RUN_TIMEOUT' ? 'timed_out' : 'cancelled', error: { code: error.code, category: error.category, retryable: error.retryable, userMessage: '查询已停止。' } };
        } else result = { ...base, status: 'failed', error: { code: 'TOOL_FAILED', category: 'internal', retryable: false, userMessage: '查询暂时不可用。' } };
      }
      if (id) await this.audit?.toolFinished?.(run, id, result, false);
      if (interruption) throw interruption;
      await run.assertCurrent();
      cache.set(key, result); results.push(result);
    }
    return results;
  }
}
