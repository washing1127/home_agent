import { type Executor, mutableRepository, appendRepository } from './base';
export function createSummariesRepositories(database: Executor) {
  return {
    processingBatches: mutableRepository(database, 'processing_batches', ["status", "completedAt"]),
    topics: mutableRepository(database, 'topics', ["normalizedTitle", "status"]),
    topicMembers: appendRepository(database, 'topic_members'),
    messageTopics: appendRepository(database, 'message_topics'),
    summaries: mutableRepository(database, 'summaries', ["status"]),
    summaryMembers: appendRepository(database, 'summary_members'),
    summaryDependencies: appendRepository(database, 'summary_dependencies'),
  };
}
