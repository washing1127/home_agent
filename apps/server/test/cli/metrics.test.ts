import { expect, test } from 'vitest';
import { OperationalMetrics } from '../../src/bootstrap/metrics';

test('exports bounded operational metrics without member or health labels', () => {
  const metrics = new OperationalMetrics();
  metrics.setWebUp(true); metrics.setWorkerUp(true); metrics.setDatabaseUp(true);
  metrics.observeTask('agent', 'failed'); metrics.observeProvider('fake-llm', 120, 'timeout', 25, 0.001);
  metrics.setDiskBytes(100, 1000); metrics.observeReminderDelay(12); metrics.setBackupStatus(1_700_000_000, true);
  const snapshot = metrics.snapshot();
  expect(snapshot.webUp).toBe(1);
  expect(JSON.stringify(snapshot)).not.toMatch(/member|symptom|messageText/i);
  expect(snapshot.taskFailed.agent).toBe(1);
});
