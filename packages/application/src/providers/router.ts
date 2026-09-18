import type { TSchema } from '@sinclair/typebox';
import { parseOrThrow, ProviderResultSchema, SafeError, type ProviderError, type ProviderType } from '@home-health/contracts';
import { randomBytes } from 'node:crypto';
import { retryDecision } from './retry-policy';
import type { ProviderAttemptContext, ProviderCallAuditStore, ProviderCallContext, ProviderResult, RegisteredProvider } from './types';
import { ProviderRegistry } from './registry';

type Circuit = { failures: number; openUntil: number; probes: number };
const cancelled = (): ProviderError => ({ category: 'cancelled', code: 'provider_cancelled', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider call was cancelled.' });
const resultUnknown = (): ProviderError => ({ category: 'result_unknown', code: 'provider_audit_unknown', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider result requires reconciliation.' });
export class ProviderRouter {
  readonly #circuits = new Map<string, Circuit>();
  readonly #now: () => Date; readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  constructor(readonly dependencies: { registry: ProviderRegistry; audit: ProviderCallAuditStore; now?: () => Date; sleep?: (ms: number, signal: AbortSignal) => Promise<void>; id?: () => string }) { this.#now = dependencies.now ?? (() => new Date()); this.#sleep = dependencies.sleep ?? abortableSleep; }
  async execute<T>(input: { providerType: ProviderType; context: ProviderCallContext; request: unknown; requestSchema: TSchema; responseSchema: TSchema; requiredCapabilities?: Readonly<Record<string, unknown>>; invoke(provider: unknown, validatedRequest: unknown, attemptNo: number, signal: AbortSignal, context: ProviderAttemptContext): Promise<ProviderResult<T>> }): Promise<ProviderResult<T>> {
    if (input.context.configSnapshotId !== this.dependencies.registry.snapshotId) throw safeFailure('PROVIDER_SNAPSHOT_MISMATCH', 'Provider configuration snapshot mismatch.');
    const route = this.dependencies.registry.routes[input.providerType]; if (!route) throw safeFailure('PROVIDER_ROUTE_MISSING', 'Provider route is not configured.');
    const candidates = this.dependencies.registry.candidates(input.providerType, input.requiredCapabilities); let attemptNo = 0; let last!: ProviderResult<T>;
    let validatedRequest: unknown;
    try { validatedRequest = parseOrThrow(input.requestSchema, input.request); }
    catch { return this.#synthetic(input, candidates[0], { category: 'invalid_request', code: 'provider_invalid_request', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider request is invalid.' }); }
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index]!; if (!this.#available(candidate, route.circuit)) continue;
      for (let local = 1; local <= route.retry.maxAttemptsPerProvider; local++) {
        if (input.context.signal.aborted) return this.#synthetic(input, candidate, cancelled());
        if (this.#now().getTime() >= Date.parse(input.context.deadlineAt)) return this.#synthetic(input, candidate, { category: 'timeout', code: 'provider_deadline', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider deadline elapsed.' });
        attemptNo++; const callId = this.dependencies.id?.() ?? uuidV7(this.#now().getTime()); const startedAt = this.#now();
        try { await this.dependencies.audit.begin({ callId, householdId: input.context.householdId, ...(input.context.runId ? { runId: input.context.runId } : {}), ...(input.context.taskRecordId ? { taskRecordId: input.context.taskRecordId } : {}), providerType: input.providerType, instanceName: candidate.config.instanceName, providerConfigId: candidate.configId, serviceName: candidate.config.serviceOrModel, purpose: input.context.purpose, attemptNo, startedAt }); }
        catch { throw safeFailure('PROVIDER_AUDIT_UNAVAILABLE', 'Provider audit could not be started.'); }
        const result = await this.#invokeWithCancellation(input, validatedRequest, candidate, attemptNo, callId);
        const finishedAt = this.#now(); const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
        const optional = { ...(result.metadata.usage ? { usage: result.metadata.usage } : {}), ...(result.metadata.estimatedCost ? { estimatedCost: result.metadata.estimatedCost.amount, currency: result.metadata.estimatedCost.currency, pricingVersion: result.metadata.estimatedCost.pricingVersion } : {}) };
        let ok: boolean;
        try { ok = await this.dependencies.audit.finish(callId, result.ok ? { status: 'succeeded', finishedAt, durationMs, ...optional, cancellationRequested: false } : { status: result.error.category === 'cancelled' ? 'cancelled' : result.error.category === 'result_unknown' ? 'unknown' : 'failed', finishedAt, durationMs, ...optional, ...(result.error.providerStatus ? { httpStatus: result.error.providerStatus } : {}), errorCategory: result.error.category, cancellationRequested: result.error.category === 'cancelled' }); }
        catch { if (result.ok) return this.#synthetic(input, candidate, resultUnknown()); throw safeFailure('PROVIDER_AUDIT_UNAVAILABLE', 'Provider audit could not be finalized.'); }
        if (!ok) { if (result.ok) return this.#synthetic(input, candidate, resultUnknown()); throw safeFailure('PROVIDER_AUDIT_CONFLICT', 'Provider audit terminal state conflict.'); }
        last = result;
        if (result.ok) { this.#success(candidate); return result; }
        this.#failure(candidate, result.error, route.circuit);
        const decision = retryDecision(result.error, local, index < candidates.length - 1, route);
        if (decision.action === 'retry') {
          const remaining = Date.parse(input.context.deadlineAt) - this.#now().getTime();
          if (remaining <= decision.delayMs) return this.#synthetic(input, candidate, { category: 'timeout', code: 'provider_deadline', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider deadline elapsed.' });
          try { await this.#sleep(decision.delayMs, input.context.signal); }
          catch { return this.#synthetic(input, candidate, cancelled()); }
          continue;
        }
        if (decision.action === 'switch') break;
        return result;
      }
    }
    return last ?? this.#synthetic(input, candidates[0], { category: 'service_unavailable', code: 'provider_unavailable', retryable: true, switchProviderAllowed: true, safeMessage: 'No Provider is currently available.' });
  }
  async #invokeWithCancellation<T>(input: { providerType: ProviderType; context: ProviderCallContext; responseSchema: TSchema; invoke(provider: unknown, validatedRequest: unknown, attemptNo: number, signal: AbortSignal, context: ProviderAttemptContext): Promise<ProviderResult<T>> }, validatedRequest: unknown, candidate: RegisteredProvider, attempt: number, callId: string): Promise<ProviderResult<T>> {
    const controller = new AbortController();
    const abort = () => controller.abort(); input.context.signal.addEventListener('abort', abort, { once: true });
    const remaining = Math.max(0, Date.parse(input.context.deadlineAt) - this.#now().getTime());
    const timerDelay = Math.min(remaining, 2_147_483_647);
    if (input.context.signal.aborted) return this.#synthetic(input, candidate, cancelled());
    if (remaining <= 0) return this.#synthetic(input, candidate, { category: 'timeout', code: 'provider_deadline', retryable: true, switchProviderAllowed: true, safeMessage: 'Provider deadline elapsed.' });
    const attemptContext = Object.freeze({ ...input.context, signal: controller.signal, providerCallId: callId, attemptNo: attempt, idempotencyKey: input.context.idempotencyKey });
    const promise = Promise.resolve().then(() => input.invoke(candidate.provider, validatedRequest, attempt, controller.signal, attemptContext));
    promise.catch(() => undefined);
    const cancellation = new Promise<ProviderResult<T>>(resolve => input.context.signal.addEventListener('abort', () => resolve(this.#synthetic(input, candidate, cancelled())), { once: true }));
    let timeoutTimer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<ProviderResult<T>>(resolve => { timeoutTimer = setTimeout(() => { resolve(this.#synthetic(input, candidate, { category: 'timeout', code: 'provider_timeout', retryable: true, switchProviderAllowed: true, safeMessage: 'Provider call timed out.' })); controller.abort(); }, timerDelay); });
    try { const result = await Promise.race([promise, cancellation, timeout]); try { parseOrThrow(ProviderResultSchema(input.responseSchema), result); } catch { return this.#synthetic(input, candidate, { category: 'invalid_response', code: 'provider_invalid_response', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider returned an invalid response.' }); } return this.#normalize(result, candidate, callId); }
    catch { return this.#synthetic(input, candidate, controller.signal.aborted && input.context.signal.aborted ? cancelled() : { category: 'internal_adapter_error', code: 'provider_adapter_error', retryable: false, switchProviderAllowed: false, safeMessage: 'Provider adapter failed.' }); }
    finally { clearTimeout(timeoutTimer!); input.context.signal.removeEventListener('abort', abort); }
  }
  #normalize<T>(result: ProviderResult<T>, candidate: RegisteredProvider, providerCallId: string): ProviderResult<T> { return { ...result, providerCallId, metadata: { ...result.metadata, providerType: candidate.config.providerType, providerInstance: candidate.config.instanceName, serviceOrModel: candidate.config.serviceOrModel } }; }
  #synthetic<T>(input: { providerType: ProviderType }, candidate: RegisteredProvider | undefined, error: ProviderError): ProviderResult<T> { const at = this.#now().toISOString(); return { ok: false, error, metadata: { schemaVersion: 1, providerType: input.providerType, providerInstance: candidate?.config.instanceName ?? 'unavailable', serviceOrModel: candidate?.config.serviceOrModel ?? 'unavailable', startedAt: at, finishedAt: at, latencyMs: 0 } }; }
  #key(candidate: RegisteredProvider) { return `${this.dependencies.registry.snapshotId}:${candidate.config.providerType}:${candidate.config.instanceName}`; }
  #available(candidate: RegisteredProvider, policy: { cooldownMs: number; probeLimit: number }) { const state = this.#circuits.get(this.#key(candidate)); if (!state || state.openUntil <= 0) return true; if (this.#now().getTime() < state.openUntil) return false; if (state.probes >= policy.probeLimit) return false; state.probes++; return true; }
  #success(candidate: RegisteredProvider) { this.#circuits.delete(this.#key(candidate)); }
  #failure(candidate: RegisteredProvider, error: ProviderError, policy: { failureThreshold: number; cooldownMs: number }) { const key = this.#key(candidate), existing = this.#circuits.get(key); if (!['network', 'timeout', 'service_unavailable'].includes(error.category)) { if (existing?.openUntil && error.category !== 'cancelled') this.#circuits.delete(key); else if (existing?.probes) existing.probes--; return; } const state = existing ?? { failures: 0, openUntil: 0, probes: 0 }; state.failures++; if (state.failures >= policy.failureThreshold) { state.openUntil = this.#now().getTime() + policy.cooldownMs; state.probes = 0; } this.#circuits.set(key, state); }
}
function safeFailure(code: string, adminMessage: string): SafeError { return new SafeError({ code, category: 'provider', retryable: false, userMessage: '外部服务暂不可用。', adminMessage }); }
function abortableSleep(ms: number, signal: AbortSignal) { return new Promise<void>((resolve, reject) => { if (signal.aborted) return reject(new Error('cancelled')); const timer = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('cancelled')); }, { once: true }); }); }
function uuidV7(now: number): string { const bytes = randomBytes(16); let time = BigInt(now); for (let index = 5; index >= 0; index--) { bytes[index] = Number(time & 255n); time >>= 8n; } bytes[6] = (bytes[6]! & 15) | 0x70; bytes[8] = (bytes[8]! & 63) | 0x80; const hex = bytes.toString('hex'); return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`; }
