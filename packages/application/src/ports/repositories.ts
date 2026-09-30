import type * as Records from './records';

export interface ReadRepository<Row> {
  findByIdIncludingHistory(householdId: string, id: string): Promise<Row | undefined>;
  lockByIdIncludingHistory(householdId: string, id: string): Promise<Row | undefined>;
  listIncludingHistory(householdId: string, options?: { after?: string; limit?: number }): Promise<{ items: Row[]; nextCursor: string | null }>;
}
export interface AppendRepository<Row, Input> extends ReadRepository<Row> {
  create(householdId: string, input: Input, recordId?: string): Promise<Row>;
}
export interface MutableRepository<Row, Input> extends AppendRepository<Row, Input> {
  update(householdId: string, id: string, changes: Partial<Input>): Promise<Row | undefined>;
}
export interface Repositories {
  members: MutableRepository<Records.MembersRecord, Records.NewMembers>;
  avatarAssets: MutableRepository<Records.AvatarAssetsRecord, Records.NewAvatarAssets>;
  memberAvatarSettings: MutableRepository<Records.MemberAvatarSettingsRecord, Records.NewMemberAvatarSettings>;
  memberUiPreferences: MutableRepository<Records.MemberUiPreferencesRecord, Records.NewMemberUiPreferences>;
  conversations: ReadRepository<Records.ConversationsRecord>;
  messages: ReadRepository<Records.MessagesRecord>;
  sourceItems: ReadRepository<Records.SourceItemsRecord>;
  healthEvents: MutableRepository<Records.HealthEventsRecord, Records.NewHealthEvents>;
  healthEventRevisions: AppendRepository<Records.HealthEventRevisionsRecord, Records.NewHealthEventRevisions>;
  healthEventMembers: AppendRepository<Records.HealthEventMembersRecord, Records.NewHealthEventMembers>;
  healthEventMemberDetails: MutableRepository<Records.HealthEventMemberDetailsRecord, Records.NewHealthEventMemberDetails>;
  healthEventRelations: AppendRepository<Records.HealthEventRelationsRecord, Records.NewHealthEventRelations>;
  healthEventSources: AppendRepository<Records.HealthEventSourcesRecord, Records.NewHealthEventSources>;
  memories: MutableRepository<Records.MemoriesRecord, Records.NewMemories>;
  memoryVersions: AppendRepository<Records.MemoryVersionsRecord, Records.NewMemoryVersions>;
  memoryMembers: AppendRepository<Records.MemoryMembersRecord, Records.NewMemoryMembers>;
  memorySuppressions: AppendRepository<Records.MemorySuppressionsRecord, Records.NewMemorySuppressions>;
  memoryVersionSources: AppendRepository<Records.MemoryVersionSourcesRecord, Records.NewMemoryVersionSources>;
  familyKnowledge: MutableRepository<Records.FamilyKnowledgeRecord, Records.NewFamilyKnowledge>;
  familyKnowledgeVersions: AppendRepository<Records.FamilyKnowledgeVersionsRecord, Records.NewFamilyKnowledgeVersions>;
  familyKnowledgeApplicableMembers: AppendRepository<Records.FamilyKnowledgeApplicableMembersRecord, Records.NewFamilyKnowledgeApplicableMembers>;
  familyKnowledgeVersionSources: AppendRepository<Records.FamilyKnowledgeVersionSourcesRecord, Records.NewFamilyKnowledgeVersionSources>;
  confirmationRequests: MutableRepository<Records.ConfirmationRequestsRecord, Records.NewConfirmationRequests>;
  reminders: MutableRepository<Records.RemindersRecord, Records.NewReminders>;
  reminderVersions: AppendRepository<Records.ReminderVersionsRecord, Records.NewReminderVersions>;
  reminderSources: AppendRepository<Records.ReminderSourcesRecord, Records.NewReminderSources>;
  reminderInstances: MutableRepository<Records.ReminderInstancesRecord, Records.NewReminderInstances>;
  idempotencyRecords: MutableRepository<Records.IdempotencyRecordsRecord, Records.NewIdempotencyRecords>;
  auditEvents: AppendRepository<Records.AuditEventsRecord, Records.NewAuditEvents>;
  summaries: MutableRepository<Records.SummariesRecord, Records.NewSummaries>;
  summaryDependencies: ReadRepository<Records.SummaryDependenciesRecord>;
  summaryRebuildTasks: { enqueue(householdId: string, summaryId: string): Promise<void> };
}
export type UnitOfWork = <Result>(work: (repositories: Repositories) => Promise<Result>) => Promise<Result>;
