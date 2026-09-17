import type { ProviderError } from '@home-health/contracts';
import type { ProviderRoute } from './types';

const switchable = new Set(['network', 'timeout', 'rate_limited', 'service_unavailable']);
export function retryDecision(error: ProviderError, attemptForProvider: number, hasFallback: boolean, route: ProviderRoute): { action: 'stop' | 'retry' | 'switch'; delayMs: number } {
  if (!switchable.has(error.category)) return { action: 'stop', delayMs: 0 };
  const delay = Math.min(route.retry.maxDelayMs, route.retry.baseDelayMs * 2 ** Math.max(0, attemptForProvider - 1));
  const effective = Math.max(delay, error.retryAfterMs ?? 0);
  if (attemptForProvider < route.retry.maxAttemptsPerProvider && error.retryable) return { action: 'retry', delayMs: effective };
  return hasFallback && error.switchProviderAllowed ? { action: 'switch', delayMs: 0 } : { action: 'stop', delayMs: 0 };
}
