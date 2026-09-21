import webPush from 'web-push';
import { createHash } from 'node:crypto';
import type { WebPushProviderDependencies } from './index';

export const standardWebPushSend: WebPushProviderDependencies['send'] = async (subscription, payload, vapid, options) => {
  if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
  try {
    const result = await webPush.sendNotification(subscription, payload, { vapidDetails: vapid, TTL: 60, urgency: 'normal', topic: webPushTopic(options.idempotencyKey) });
    return { statusCode: result.statusCode, headers: normalizeHeaders(result.headers) };
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'statusCode' in cause && typeof cause.statusCode === 'number') {
      const headers = 'headers' in cause && cause.headers && typeof cause.headers === 'object' ? normalizeHeaders(cause.headers as Record<string, unknown>) : undefined;
      return { statusCode: cause.statusCode, ...(headers ? { headers } : {}) };
    }
    throw cause;
  }
};

export function webPushTopic(idempotencyKey: string) { return createHash('sha256').update(idempotencyKey).digest('base64url').slice(0, 32); }

function normalizeHeaders(input: Record<string, unknown>): Record<string, string> { return Object.fromEntries(Object.entries(input).flatMap(([key, value]) => typeof value === 'string' ? [[key.toLowerCase(), value]] : [])); }
