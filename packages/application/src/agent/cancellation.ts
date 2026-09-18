import { SafeError } from '../../../contracts/src/errors';

/** Stop awaiting non-cooperative adapters; their late results never re-enter the run. */
export async function boundedAwait<T>(operation: Promise<T>, signal: AbortSignal, deadline: Date): Promise<T> {
  let abort = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const interruption = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new SafeError({ code: signal.reason === 'superseded' ? 'RUN_SUPERSEDED' : 'RUN_CANCELLED', category: 'cancelled', retryable: false, userMessage: '运行已停止。' }));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    timer = setTimeout(() => reject(new SafeError({ code: 'RUN_TIMEOUT', category: 'timeout', retryable: true, userMessage: '处理超时。' })), Math.max(0, Math.min(2_147_483_647, deadline.getTime() - Date.now())));
  });
  try { return await Promise.race([operation, interruption]); }
  finally { if (timer) clearTimeout(timer); signal.removeEventListener('abort', abort); }
}
