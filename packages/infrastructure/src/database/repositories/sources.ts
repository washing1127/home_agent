import { type Executor, appendRepository } from './base';
export function createSourcesRepositories(database: Executor) {
  return {
    sourceItems: appendRepository(database, 'source_items'),
    healthEventSources: appendRepository(database, 'health_event_sources'),
    memoryVersionSources: appendRepository(database, 'memory_version_sources'),
    profileVersionSources: appendRepository(database, 'profile_version_sources'),
    examinationReportSources: appendRepository(database, 'examination_report_sources'),
    examinationItemSources: appendRepository(database, 'examination_item_sources'),
    familyKnowledgeVersionSources: appendRepository(database, 'family_knowledge_version_sources'),
    reminderSources: appendRepository(database, 'reminder_sources'),
    summarySources: appendRepository(database, 'summary_sources'),
  };
}
