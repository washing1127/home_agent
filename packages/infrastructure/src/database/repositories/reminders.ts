import { type Executor, mutableRepository, appendRepository } from './base';
export function createRemindersRepositories(database: Executor) {
  return {
    confirmationRequests: mutableRepository(database, 'confirmation_requests', ["status", "respondedAt", "responseMessageId"]),
    reminders: mutableRepository(database, 'reminders', ["content", "timezone", "scheduledAt", "recurrenceSchemaVersion", "recurrenceRuleJson", "status", "currentVersionId", "nextTriggerAt"]),
    reminderVersions: appendRepository(database, 'reminder_versions'),
    reminderInstances: mutableRepository(database, 'reminder_instances', ["status", "triggeredAt", "completedAt"]),
    pushSubscriptions: mutableRepository(database, 'push_subscriptions', ["status", "revokedAt"]),
    pushAttempts: mutableRepository(database, 'push_attempts', ["status", "errorCategory", "finishedAt"]),
  };
}
