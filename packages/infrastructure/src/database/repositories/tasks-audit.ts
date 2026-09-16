import { type Executor, mutableRepository, appendRepository } from './base';
export function createTasksAuditRepositories(database: Executor) {
  return {
    taskRecords: mutableRepository(database, 'task_records', ["status", "bossJobId", "attemptCount", "scheduledAt", "startedAt", "finishedAt", "errorCategory"]),
    idempotencyRecords: mutableRepository(database, 'idempotency_records', ["status", "businessRecordType", "businessRecordId", "responseSummaryJson"]),
    auditEvents: appendRepository(database, 'audit_events'),
    dailyMemberActivity: appendRepository(database, 'daily_member_activity'),
  };
}
