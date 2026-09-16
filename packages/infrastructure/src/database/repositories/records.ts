import type { RecordOf, NewRecordOf } from './base';

// Public persistence values use camelCase. SQL table metadata remains internal.
export type Household = RecordOf<'households'>;
export type Member = RecordOf<'members'>;
export type NewMember = NewRecordOf<'members'>;
export type Conversation = RecordOf<'conversations'>;
export type Message = RecordOf<'messages'>;
export type Attachment = RecordOf<'attachments'>;
export type AgentRun = RecordOf<'agent_runs'>;
export type SourceItem = RecordOf<'source_items'>;
export type HealthEvent = RecordOf<'health_events'>;
export type Memory = RecordOf<'memories'>;
export type MemoryVersion = RecordOf<'memory_versions'>;
export type ExaminationReport = RecordOf<'examination_reports'>;
export type ExaminationItem = RecordOf<'examination_items'>;
export type FamilyKnowledge = RecordOf<'family_knowledge'>;
export type ConfirmationRequest = RecordOf<'confirmation_requests'>;
export type Reminder = RecordOf<'reminders'>;
export type ReminderInstance = RecordOf<'reminder_instances'>;
export type Summary = RecordOf<'summaries'>;
export type TaskRecord = RecordOf<'task_records'>;
export type IdempotencyRecord = RecordOf<'idempotency_records'>;
export type AuditEvent = RecordOf<'audit_events'>;
