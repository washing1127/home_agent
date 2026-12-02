import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { ProviderAttemptContext } from '@home-health/application';

export class ModelTraceWriteError extends Error {
  constructor() { super('MODEL_TRACE_WRITE_FAILED'); }
}
export type ModelWireTrace = {
  response(httpStatus: number, body: string): Promise<void>;
  finish(status: 'succeeded' | 'failed', errorCode?: string): Promise<void>;
};
/** Opt-in sensitive diagnostic files. Never accepts or records HTTP headers. */
export async function startModelWireTrace(directory: string, input: {
  context: ProviderAttemptContext; instanceName: string; model: string; url: string;
  body: string; credential: string;
}): Promise<ModelWireTrace> {
  const id = `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}`;
  const redact = (value: string) => input.credential ? value.replaceAll(input.credential, '[REDACTED_CREDENTIAL]') : value;
  const write = async (part: string, value: Record<string, unknown>) => {
    try { await writeFile(join(directory, `${id}.${part}.json`), JSON.stringify({ schemaVersion: 1, traceId: id, at: new Date().toISOString(), ...value }, null, 2), { mode: 0o600, flag: 'wx' }); }
    catch { throw new ModelTraceWriteError(); }
  };
  try {
    if (!isAbsolute(directory)) throw new ModelTraceWriteError();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new ModelTraceWriteError();
    await chmod(directory, 0o700);
    const url = new URL(input.url);
    await write('request', {
      runId: input.context.runId ?? null, providerCallId: input.context.providerCallId,
      attemptNo: input.context.attemptNo, purpose: input.context.purpose,
      instanceName: input.instanceName, model: input.model, method: 'POST',
      url: redact(`${url.origin}${url.pathname}`), body: redact(input.body),
    });
  } catch { throw new ModelTraceWriteError(); }
  return {
    response: (httpStatus, body) => write('response', { httpStatus, body: redact(body) }),
    finish: (status, errorCode) => write('result', { status, ...(errorCode ? { errorCode } : {}) }),
  };
}
