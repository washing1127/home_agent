import type { Executor } from './base';
import { createIdentityRepositories } from './identity';
import { createConversationsRepositories } from './conversations';
import { createAgentRepositories } from './agent';
import { createHealthEventsRepositories } from './health-events';
import { createExaminationsRepositories } from './examinations';
import { createMemoryRepositories } from './memory';
import { createRemindersRepositories } from './reminders';
import { createSummariesRepositories } from './summaries';
import { createTasksAuditRepositories } from './tasks-audit';
import { createSourcesRepositories } from './sources';
import { createSummaryRebuildTaskPort } from '../summary-store';
export function createRepositories(database: Executor) {
  return {
    ...createIdentityRepositories(database),
    ...createConversationsRepositories(database),
    ...createAgentRepositories(database),
    ...createHealthEventsRepositories(database),
    ...createExaminationsRepositories(database),
    ...createMemoryRepositories(database),
    ...createRemindersRepositories(database),
    ...createSummariesRepositories(database),
    ...createTasksAuditRepositories(database),
    ...createSourcesRepositories(database),
    summaryRebuildTasks: createSummaryRebuildTaskPort(database),
  };
}
export type Repositories = ReturnType<typeof createRepositories>;
