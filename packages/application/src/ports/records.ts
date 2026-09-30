import type { JsonValue } from '../../../contracts/src/common';

// Application-owned business records. Infrastructure implements these structural ports.

export interface MembersRecord {
  id: string;
  householdId: string;
  memberKind: 'login_capable' | 'managed';
  role: 'admin' | 'member';
  displayName: string;
  preferredName: string;
  status: 'active' | 'inactive';
  updatedAt: Date;
  createdAt: Date;
}

export type NewMembers = Omit<MembersRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface AvatarAssetsRecord { id:string; householdId:string; uploadedByMemberId:string; purpose:'member'|'assistant'; contentHash:string; storageKey:string; mediaType:'image/webp'; byteSize:string; width:number; height:number; version:number; status:'active'|'superseded'; createdAt:Date }
export type NewAvatarAssets = Omit<AvatarAssetsRecord,'id'|'householdId'|'createdAt'>;
export interface MemberAvatarSettingsRecord { id:string; householdId:string; memberId:string; avatarAssetId:string|null; version:number; updatedByMemberId:string; createdAt:Date; updatedAt:Date }
export type NewMemberAvatarSettings = Omit<MemberAvatarSettingsRecord,'id'|'householdId'|'createdAt'|'updatedAt'>;
export interface MemberUiPreferencesRecord { id:string; householdId:string; memberId:string; assistantAvatarAssetId:string|null; fontScale:'system'|'standard'|'large'|'extra_large'; version:number; createdAt:Date; updatedAt:Date }
export type NewMemberUiPreferences = Omit<MemberUiPreferencesRecord,'id'|'householdId'|'createdAt'|'updatedAt'>;

export interface ConversationsRecord {
  id: string;
  householdId: string;
  ownerMemberId: string;
  nextSequence: string;
  processingVersion: string;
  lastMessageAt: Date | null;
  createdAt: Date;
}

export type NewConversations = Omit<ConversationsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'nextSequence' | 'processingVersion' | 'lastMessageAt'> & Partial<Pick<ConversationsRecord, 'nextSequence' | 'processingVersion' | 'lastMessageAt'>>;

export interface MessagesRecord {
  id: string;
  householdId: string;
  conversationId: string;
  sequenceNo: string;
  role: 'user' | 'assistant' | 'system_event';
  operatorMemberId: string | null;
  contentType: 'text' | 'audio' | 'image' | 'pdf' | 'link' | 'mixed';
  originalText: string | null;
  replyToMessageId: string | null;
  assistantStatus: 'draft' | 'complete' | 'superseded' | 'failed' | null;
  submittedViaSessionId: string | null;
  clientMessageKey: string | null;
  createdAt: Date;
}

export type NewMessages = Omit<MessagesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'operatorMemberId' | 'originalText' | 'replyToMessageId' | 'assistantStatus' | 'submittedViaSessionId' | 'clientMessageKey'> & Partial<Pick<MessagesRecord, 'operatorMemberId' | 'originalText' | 'replyToMessageId' | 'assistantStatus' | 'submittedViaSessionId' | 'clientMessageKey'>>;

export interface SourceItemsRecord {
  id: string;
  householdId: string;
  sourceKind: 'message' | 'attachment' | 'attachment_derivative' | 'tool_result' | 'user_confirmation' | 'admin_operation';
  messageId: string | null;
  attachmentId: string | null;
  attachmentDerivativeId: string | null;
  toolCallId: string | null;
  auditEventId: string | null;
  locationJson: JsonValue | null;
  createdAt: Date;
}

export type NewSourceItems = Omit<SourceItemsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'messageId' | 'attachmentId' | 'attachmentDerivativeId' | 'toolCallId' | 'auditEventId' | 'locationJson'> & Partial<Pick<SourceItemsRecord, 'messageId' | 'attachmentId' | 'attachmentDerivativeId' | 'toolCallId' | 'auditEventId' | 'locationJson'>>;

export interface HealthEventsRecord {
  id: string;
  householdId: string;
  eventKind: 'sleep' | 'measurement' | 'diet' | 'exercise' | 'symptom' | 'daily_health' | 'medical' | 'plan';
  eventSchemaVersion: number;
  eventDataJson: JsonValue;
  recordedByMemberId: string;
  occurredStartAt: Date | null;
  occurredEndAt: Date | null;
  timePrecision: 'year' | 'month' | 'day' | 'instant' | 'range' | 'unknown';
  originalTimeExpression: string | null;
  timezone: string;
  eventState: 'planned' | 'ongoing' | 'occurred' | 'cancelled';
  confirmationStatus: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  statementKind: 'self_report' | 'family_report' | 'document_extract' | 'external_data';
  currentRevisionNo: number;
  supersededByEventId: string | null;
  normalizedText: string;
  keywords: string[];
  updatedAt: Date;
  createdAt: Date;
}

export type NewHealthEvents = Omit<HealthEventsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'occurredStartAt' | 'occurredEndAt' | 'originalTimeExpression' | 'timezone' | 'supersededByEventId' | 'normalizedText' | 'keywords'> & Partial<Pick<HealthEventsRecord, 'occurredStartAt' | 'occurredEndAt' | 'originalTimeExpression' | 'timezone' | 'supersededByEventId' | 'normalizedText' | 'keywords'>>;

export interface HealthEventRevisionsRecord {
  id: string;
  householdId: string;
  healthEventId: string;
  revisionNo: number;
  oldStateJson: JsonValue | null;
  snapshotJson: JsonValue;
  changeReason: string;
  operatorMemberId: string;
  sourceItemId: string | null;
  createdAt: Date;
}

export type NewHealthEventRevisions = Omit<HealthEventRevisionsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'oldStateJson' | 'sourceItemId'> & Partial<Pick<HealthEventRevisionsRecord, 'oldStateJson' | 'sourceItemId'>>;

export interface HealthEventMembersRecord {
  id: string;
  householdId: string;
  healthEventId: string;
  memberId: string;
  relationKind: 'subject' | 'participant' | 'observed_subject';
  createdAt: Date;
}

export type NewHealthEventMembers = Omit<HealthEventMembersRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface HealthEventMemberDetailsRecord {
  id: string;
  householdId: string;
  healthEventId: string;
  memberId: string;
  detailSchemaVersion: number;
  detailJson: JsonValue;
  occurredStartAt: Date | null;
  occurredEndAt: Date | null;
  timePrecision: 'year' | 'month' | 'day' | 'instant' | 'range' | 'unknown';
  confirmationStatus: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  currentRevisionNo: number;
  createdAt: Date;
}

export type NewHealthEventMemberDetails = Omit<HealthEventMemberDetailsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'occurredStartAt' | 'occurredEndAt'> & Partial<Pick<HealthEventMemberDetailsRecord, 'occurredStartAt' | 'occurredEndAt'>>;

export interface HealthEventRelationsRecord {
  id: string;
  householdId: string;
  fromEventId: string;
  toEventId: string;
  relationKind: 'member_detail_of' | 'realizes_plan' | 'corrects' | 'possibly_related_to' | 'follow_up_of';
  createdByMemberId: string;
  sourceItemId: string;
  confirmationStatus: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  createdAt: Date;
}

export type NewHealthEventRelations = Omit<HealthEventRelationsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface HealthEventSourcesRecord {
  id: string;
  householdId: string;
  healthEventId: string;
  sourceItemId: string;
  usageRole: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  createdAt: Date;
}

export type NewHealthEventSources = Omit<HealthEventSourcesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface MemoriesRecord {
  id: string;
  householdId: string;
  primaryMemberId: string | null;
  memoryType: string;
  currentVersionId: string;
  status: 'active' | 'pending' | 'withdrawn' | 'rejected' | 'superseded';
  createdAt: Date;
}

export type NewMemories = Omit<MemoriesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'primaryMemberId'> & Partial<Pick<MemoriesRecord, 'primaryMemberId'>>;

export interface MemoryVersionsRecord {
  id: string;
  householdId: string;
  memoryId: string;
  versionNo: number;
  schemaVersion: number;
  contentJson: JsonValue;
  normalizedText: string;
  keywords: string[];
  recordedByMemberId: string;
  statementKind: 'self_report' | 'family_report' | 'document_extract' | 'external_data';
  confirmationStatus: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  effectiveFrom: Date | null;
  effectiveUntil: Date | null;
  changeReason: string | null;
  createdAt: Date;
}

export type NewMemoryVersions = Omit<MemoryVersionsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'keywords' | 'effectiveFrom' | 'effectiveUntil' | 'changeReason'> & Partial<Pick<MemoryVersionsRecord, 'keywords' | 'effectiveFrom' | 'effectiveUntil' | 'changeReason'>>;

export interface MemoryMembersRecord {
  id: string;
  householdId: string;
  memoryId: string;
  memberId: string;
  createdAt: Date;
}

export type NewMemoryMembers = Omit<MemoryMembersRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface MemorySuppressionsRecord {
  id: string;
  householdId: string;
  memberId: string | null;
  sourceFingerprint: string;
  memoryType: string;
  memoryId: string | null;
  actionProposalId: string | null;
  reason: string;
  createdAt: Date;
}

export type NewMemorySuppressions = Omit<MemorySuppressionsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'memberId' | 'memoryId' | 'actionProposalId'> & Partial<Pick<MemorySuppressionsRecord, 'memberId' | 'memoryId' | 'actionProposalId'>>;

export interface MemoryVersionSourcesRecord {
  id: string;
  householdId: string;
  memoryVersionId: string;
  sourceItemId: string;
  usageRole: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  createdAt: Date;
}

export type NewMemoryVersionSources = Omit<MemoryVersionSourcesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface FamilyKnowledgeRecord {
  id: string;
  householdId: string;
  currentVersionId: string;
  knowledgeType: string;
  status: 'active' | 'pending' | 'withdrawn' | 'rejected' | 'superseded';
  createdAt: Date;
}

export type NewFamilyKnowledge = Omit<FamilyKnowledgeRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface FamilyKnowledgeVersionsRecord {
  id: string;
  householdId: string;
  familyKnowledgeId: string;
  versionNo: number;
  schemaVersion: number;
  contentJson: JsonValue;
  normalizedText: string;
  keywords: string[];
  recordedByMemberId: string;
  confirmationStatus: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  sharingIntent: 'explicit_user_request' | 'admin_operation';
  effectiveFrom: Date | null;
  effectiveUntil: Date | null;
  changeReason: string | null;
  createdAt: Date;
}

export type NewFamilyKnowledgeVersions = Omit<FamilyKnowledgeVersionsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'keywords' | 'effectiveFrom' | 'effectiveUntil' | 'changeReason'> & Partial<Pick<FamilyKnowledgeVersionsRecord, 'keywords' | 'effectiveFrom' | 'effectiveUntil' | 'changeReason'>>;

export interface FamilyKnowledgeApplicableMembersRecord {
  id: string;
  householdId: string;
  familyKnowledgeId: string;
  memberId: string;
  createdAt: Date;
}

export type NewFamilyKnowledgeApplicableMembers = Omit<FamilyKnowledgeApplicableMembersRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface FamilyKnowledgeVersionSourcesRecord {
  id: string;
  householdId: string;
  familyKnowledgeVersionId: string;
  sourceItemId: string;
  usageRole: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  createdAt: Date;
}

export type NewFamilyKnowledgeVersionSources = Omit<FamilyKnowledgeVersionSourcesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface ConfirmationRequestsRecord {
  id: string;
  householdId: string;
  conversationId: string;
  operatorMemberId: string;
  objectType: string;
  candidateObjectId: string;
  reason: 'critical_fact' | 'ambiguous_member' | 'ambiguous_time' | 'conflict' | 'reminder_creation';
  schemaVersion: number;
  displaySnapshotJson: JsonValue;
  status: 'pending' | 'confirmed' | 'modified' | 'rejected' | 'expired' | 'superseded';
  respondedAt: Date | null;
  expiresAt: Date | null;
  responseMessageId: string | null;
  createdAt: Date;
}

export type NewConfirmationRequests = Omit<ConfirmationRequestsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'respondedAt' | 'expiresAt' | 'responseMessageId'> & Partial<Pick<ConfirmationRequestsRecord, 'respondedAt' | 'expiresAt' | 'responseMessageId'>>;

export interface RemindersRecord {
  id: string;
  householdId: string;
  createdByMemberId: string;
  recipientMemberId: string;
  content: string;
  timezone: string;
  scheduledAt: Date | null;
  recurrenceSchemaVersion: number | null;
  recurrenceRuleJson: JsonValue | null;
  status: 'pending_confirmation' | 'active' | 'paused' | 'cancelled' | 'completed';
  currentVersionId: string;
  nextTriggerAt: Date | null;
  updatedAt: Date;
  createdAt: Date;
}

export type NewReminders = Omit<RemindersRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'scheduledAt' | 'recurrenceSchemaVersion' | 'recurrenceRuleJson' | 'nextTriggerAt'> & Partial<Pick<RemindersRecord, 'scheduledAt' | 'recurrenceSchemaVersion' | 'recurrenceRuleJson' | 'nextTriggerAt'>>;

export interface ReminderVersionsRecord {
  id: string;
  householdId: string;
  reminderId: string;
  versionNo: number;
  schemaVersion: number;
  content: string;
  timezone: string;
  scheduledAt: Date | null;
  recurrenceRuleJson: JsonValue | null;
  recordedByMemberId: string;
  changeReason: string | null;
  createdAt: Date;
}

export type NewReminderVersions = Omit<ReminderVersionsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'scheduledAt' | 'recurrenceRuleJson' | 'changeReason'> & Partial<Pick<ReminderVersionsRecord, 'scheduledAt' | 'recurrenceRuleJson' | 'changeReason'>>;

export interface ReminderSourcesRecord {
  id: string;
  householdId: string;
  reminderId: string;
  sourceItemId: string;
  usageRole: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  createdAt: Date;
}

export type NewReminderSources = Omit<ReminderSourcesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt'> ;

export interface ReminderInstancesRecord {
  id: string;
  householdId: string;
  reminderId: string;
  reminderVersion: number;
  scheduledAt: Date;
  status: 'pending' | 'triggered' | 'completed' | 'snoozed' | 'cancelled';
  snoozedFromInstanceId: string | null;
  triggerKey: string;
  triggeredAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
}

export type NewReminderInstances = Omit<ReminderInstancesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'snoozedFromInstanceId' | 'triggeredAt' | 'completedAt'> & Partial<Pick<ReminderInstancesRecord, 'snoozedFromInstanceId' | 'triggeredAt' | 'completedAt'>>;

export interface IdempotencyRecordsRecord {
  id: string;
  householdId: string;
  scope: string;
  idempotencyKey: string;
  requestFingerprint: string;
  status: 'processing' | 'succeeded' | 'failed' | 'unknown';
  businessRecordType: string | null;
  businessRecordId: string | null;
  responseSummaryJson: JsonValue | null;
  expiresAt: Date | null;
  expiryPolicy: string;
  createdAt: Date;
}

export type NewIdempotencyRecords = Omit<IdempotencyRecordsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'businessRecordType' | 'businessRecordId' | 'responseSummaryJson' | 'expiresAt'> & Partial<Pick<IdempotencyRecordsRecord, 'businessRecordType' | 'businessRecordId' | 'responseSummaryJson' | 'expiresAt'>>;

export interface AuditEventsRecord {
  id: string;
  householdId: string;
  operatorMemberId: string | null;
  systemSubject: string | null;
  operationType: string;
  targetType: string;
  targetId: string;
  reason: string | null;
  sourceItemId: string | null;
  runId: string | null;
  beforeVersionId: string | null;
  afterVersionId: string | null;
  metadataJson: JsonValue;
  createdAt: Date;
}

export type NewAuditEvents = Omit<AuditEventsRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'operatorMemberId' | 'systemSubject' | 'reason' | 'sourceItemId' | 'runId' | 'beforeVersionId' | 'afterVersionId' | 'metadataJson'> & Partial<Pick<AuditEventsRecord, 'operatorMemberId' | 'systemSubject' | 'reason' | 'sourceItemId' | 'runId' | 'beforeVersionId' | 'afterVersionId' | 'metadataJson'>>;

export interface SummariesRecord {
  id: string;
  householdId: string;
  summaryKind: 'processing_batch' | 'topic' | 'member_period' | 'run_progress';
  conversationId: string | null;
  memberId: string | null;
  processingBatchId: string | null;
  topicId: string | null;
  schemaVersion: number;
  body: string;
  indexJson: JsonValue;
  normalizedText: string;
  keywords: string[];
  periodStart: Date | null;
  periodEnd: Date | null;
  startSequenceNo: string | null;
  endSequenceNo: string | null;
  modelCallId: string | null;
  runId: string | null;
  status: 'active' | 'expired' | 'failed';
  generatedAt: Date;
  createdAt: Date;
}

export type NewSummaries = Omit<SummariesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'conversationId' | 'memberId' | 'processingBatchId' | 'topicId' | 'normalizedText' | 'keywords' | 'periodStart' | 'periodEnd' | 'startSequenceNo' | 'endSequenceNo' | 'modelCallId' | 'runId' | 'generatedAt'> & Partial<Pick<SummariesRecord, 'conversationId' | 'memberId' | 'processingBatchId' | 'topicId' | 'normalizedText' | 'keywords' | 'periodStart' | 'periodEnd' | 'startSequenceNo' | 'endSequenceNo' | 'modelCallId' | 'runId' | 'generatedAt'>>;

export interface SummaryDependenciesRecord {
  id: string;
  householdId: string;
  summaryId: string;
  healthEventId: string | null;
  healthEventRevisionNo: number | null;
  memoryVersionId: string | null;
  profileVersionId: string | null;
  familyKnowledgeVersionId: string | null;
  examinationReportVersionId: string | null;
  examinationItemId: string | null;
  examinationItemRevisionNo: number | null;
  reminderVersionId: string | null;
  dependencySummaryId: string | null;
  createdAt: Date;
}

export type NewSummaryDependencies = Omit<SummaryDependenciesRecord, 'id' | 'householdId' | 'createdAt' | 'updatedAt' | 'healthEventId' | 'healthEventRevisionNo' | 'memoryVersionId' | 'profileVersionId' | 'familyKnowledgeVersionId' | 'examinationReportVersionId' | 'examinationItemId' | 'examinationItemRevisionNo' | 'reminderVersionId' | 'dependencySummaryId'> & Partial<Pick<SummaryDependenciesRecord, 'healthEventId' | 'healthEventRevisionNo' | 'memoryVersionId' | 'profileVersionId' | 'familyKnowledgeVersionId' | 'examinationReportVersionId' | 'examinationItemId' | 'examinationItemRevisionNo' | 'reminderVersionId' | 'dependencySummaryId'>>;
