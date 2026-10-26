import pino, { type Logger, type LoggerOptions } from 'pino';

const allowed = new Set(['time','level','service','version','requestId','runId','taskId','providerCallId','auditId','route','taskName','status','errorCategory','durationMs','tokens','estimatedCost','byteSize','pageCount','configVersion','queue','attempt','method','httpStatus','event','harnessSha256','contextSection','originalCount','retainedCount','trimReason','estimatedInputTokens']);
const secretKey = /(?:secret|token|cookie|csrf|authorization|api.?key|password|credential|private.?key|invite|invitation|attachment.?path|file.?path|body|content|text|prompt|response|ocr|asr|health|url)/i;
const secretValue = /(?:bearer\s+|session=|csrf=|sk-[a-z0-9_-]+)/i;

function safeScalar(value: unknown): string | number | boolean | null {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  const text = String(value); return secretValue.test(text) ? '[REDACTED]' : text.slice(0, 256);
}
/** Build a new record from an allowlist; the input object is never mutated. */
export function redactLogRecord(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'contextSection') { if (typeof value === 'string' && ['currentMessage','recentMessages','members','pendingConfirmations','retrievedContext','toolResults','currentReceipts'].includes(value)) result[key] = value; continue; }
    if (key === 'estimatedInputTokens') { if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 65_536) result[key] = value; continue; }
    if (secretKey.test(key)) continue;
    if (allowed.has(key)) result[key] = safeScalar(value);
    else if (key === 'error' && value && typeof value === 'object') {
      const error = value as Record<string, unknown>;
      result.error = { ...(error.name ? { name: safeScalar(error.name) } : {}), ...(error.category ? { category: safeScalar(error.category) } : {}), message: '[REDACTED]' };
    }
  }
  return result;
}
export function createOperationalLogger(bindings: Readonly<{ service: 'web' | 'worker' | 'admin'; version: string }>, options: LoggerOptions = {}): Logger {
  return pino({ ...options, base: null, messageKey: 'event', hooks:{logMethod(args,method){const safe=args.map((value,index)=>index===0&&typeof value==='string'?'event':value);return method.apply(this,safe as Parameters<typeof method>);}},formatters: { log: object => redactLogRecord({ ...bindings, ...object }) } });
}
