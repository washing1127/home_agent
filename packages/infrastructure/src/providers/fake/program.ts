import type { ProviderError, ProviderResult, ProviderType } from '@home-health/application';
import { createHash } from 'node:crypto';

export type FakeStep<T = unknown> =
  | { kind: 'success'; value: T; delayMs?: number; ignoreAbort?: boolean; usage?: Record<string, unknown>; estimatedCost?: { amount: string; currency: string; pricingVersion: string } }
  | { kind: 'failure'; error: ProviderError; delayMs?: number; ignoreAbort?: boolean }
  | { kind: 'throw'; delayMs?: number; ignoreAbort?: boolean };
export class FakeProgram {
  readonly calls: Array<{ operation: string; requestFingerprint: string }> = [];
  readonly #steps: FakeStep[];
  constructor(steps: FakeStep[] = []) { this.#steps = [...steps]; }
  enqueue(step: FakeStep): void { this.#steps.push(step); }
  async run<T>(providerType: ProviderType, instance: string, service: string, operation: string, request: unknown, signal: AbortSignal): Promise<ProviderResult<T>> {
    this.calls.push({ operation, requestFingerprint: createHash('sha256').update(JSON.stringify(request) ?? 'undefined').digest('hex') }); const step = this.#steps.shift() ?? { kind: 'success', value: {} }; const startedAt = new Date();
    if (step.delayMs) await delay(step.delayMs, step.ignoreAbort ? undefined : signal);
    if (signal.aborted && !step.ignoreAbort) return result<T>(false, providerType, instance, service, startedAt, undefined, cancelled());
    if (step.kind === 'throw') throw new Error('Programmed fake adapter failure');
    if (step.kind === 'failure') return result<T>(false, providerType, instance, service, startedAt, undefined, step.error);
    return result(true, providerType, instance, service, startedAt, step.value as T, undefined, step.usage, step.estimatedCost);
  }
}
function result<T>(ok: boolean, type: ProviderType, instance: string, service: string, startedAt: Date, value?: T, error?: ProviderError, usage?: Record<string, unknown>, estimatedCost?: { amount: string; currency: string; pricingVersion: string }): ProviderResult<T> { const finishedAt = new Date(); const metadata = { schemaVersion: 1 as const, providerType: type, providerInstance: instance, serviceOrModel: service, startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), latencyMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()), ...(usage ? { usage } : {}), ...(estimatedCost ? { estimatedCost } : {}) }; return ok ? { ok: true, value: value as T, metadata } : { ok: false, error: error!, metadata }; }
function cancelled(): ProviderError { return { category: 'cancelled', code: 'fake_cancelled', retryable: false, switchProviderAllowed: false, safeMessage: 'Fake call cancelled.' }; }
function delay(ms: number, signal?: AbortSignal) { return new Promise<void>((resolve, reject) => { const timer = setTimeout(resolve, ms); signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('cancelled')); }, { once: true }); }); }
