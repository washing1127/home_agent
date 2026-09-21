export interface MetricsSnapshot {
  webUp: 0 | 1; workerUp: 0 | 1; databaseUp: 0 | 1;
  httpErrors: Record<string, number>; sseConnections: number; uploadFailures: number;
  taskPending: Record<string, number>; taskFailed: Record<string, number>; taskOldestAgeSeconds: Record<string, number>;
  provider: Record<string, { calls: number; errors: number; latencyMsTotal: number; tokens: number; estimatedCost: number; cooldown: 0 | 1 }>;
  disk: { usedBytes: number; totalBytes: number }; reminder: { observations: number; delaySecondsTotal: number; pushFailures: number; unknown: number };
  backup: { lastSuccessEpochSeconds: number; verified: 0 | 1 }; attachmentBytes: number; databaseBytes: number;
}
const increment = (record: Record<string, number>, key: string, amount = 1) => { record[key] = (record[key] ?? 0) + amount; };
const bounded=(value:string,allowed:readonly string[])=>allowed.includes(value)?value:'other';
export class OperationalMetrics {
  private readonly value: MetricsSnapshot = { webUp: 0, workerUp: 0, databaseUp: 0, httpErrors: {}, sseConnections: 0, uploadFailures: 0, taskPending: {}, taskFailed: {}, taskOldestAgeSeconds: {}, provider: {}, disk: { usedBytes: 0, totalBytes: 0 }, reminder: { observations: 0, delaySecondsTotal: 0, pushFailures: 0, unknown: 0 }, backup: { lastSuccessEpochSeconds: 0, verified: 0 }, attachmentBytes: 0, databaseBytes: 0 };
  setWebUp(up: boolean) { this.value.webUp = up ? 1 : 0; }
  setWorkerUp(up: boolean) { this.value.workerUp = up ? 1 : 0; }
  setDatabaseUp(up: boolean) { this.value.databaseUp = up ? 1 : 0; }
  observeHttp(route: string, status: number) { if (status >= 400) increment(this.value.httpErrors, `${bounded(route,['auth','messages','attachments','queries','sse','reminders','push','tts','confirmations','health'])}:${Math.floor(status / 100)}xx`); }
  setSseConnections(count: number) { this.value.sseConnections = Math.max(0, count); }
  recordUploadFailure() { this.value.uploadFailures += 1; }
  setTaskQueue(queue: string, pending: number, oldestAgeSeconds: number) {const key=bounded(queue,['agent','attachment','summary','reminder','media','maintenance']);this.value.taskPending[key] = Math.max(0, pending); this.value.taskOldestAgeSeconds[key] = Math.max(0, oldestAgeSeconds); }
  observeTask(queue: string, status: string) { if (status === 'failed') increment(this.value.taskFailed,bounded(queue,['agent','attachment','summary','reminder','media','maintenance'])); }
  observeProvider(provider: string, latencyMs: number, errorCategory: string | null, tokens: number, estimatedCost: number, cooldown = false) {const key=bounded(provider,['llm','asr','tts','vision','pdf','nutrition','weather','places','push','fake-llm']);const current = this.value.provider[key] ?? { calls: 0, errors: 0, latencyMsTotal: 0, tokens: 0, estimatedCost: 0, cooldown: 0 as 0 | 1 }; current.calls += 1; current.latencyMsTotal += Math.max(0, latencyMs); current.tokens += Math.max(0, tokens); current.estimatedCost += Math.max(0, estimatedCost); if (errorCategory) current.errors += 1; current.cooldown = cooldown ? 1 : 0; this.value.provider[key] = current; }
  setDiskBytes(usedBytes: number, totalBytes: number) { this.value.disk = { usedBytes: Math.max(0, usedBytes), totalBytes: Math.max(0, totalBytes) }; }
  setStorageGrowth(databaseBytes: number, attachmentBytes: number) { this.value.databaseBytes = Math.max(0, databaseBytes); this.value.attachmentBytes = Math.max(0, attachmentBytes); }
  observeReminderDelay(seconds: number) { this.value.reminder.observations += 1; this.value.reminder.delaySecondsTotal += Math.max(0, seconds); }
  observePush(status: 'failed' | 'unknown' | 'succeeded') { if (status === 'failed') this.value.reminder.pushFailures += 1; if (status === 'unknown') this.value.reminder.unknown += 1; }
  setBackupStatus(lastSuccessEpochSeconds: number, verified: boolean) { this.value.backup = { lastSuccessEpochSeconds, verified: verified ? 1 : 0 }; }
  snapshot(): MetricsSnapshot { return structuredClone(this.value); }
}
export const operationalMetrics=new OperationalMetrics();
