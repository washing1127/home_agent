import type { Generated, ColumnType } from 'kysely';
import type { AgentRunStatus } from './run-status';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type Timestamp = ColumnType<Date, Date, Date>;
type Int64 = ColumnType<string, string, string>;
type Decimal = ColumnType<string, string, string>;

export interface HouseholdsTable {
  id: string;
  name: string;
  default_timezone: Generated<string>;
  status: 'active' | 'suspended';
  created_at: Generated<Date>;
}

export interface MembersTable {
  id: string;
  household_id: string;
  member_kind: 'login_capable' | 'managed';
  role: 'admin' | 'member';
  display_name: string;
  preferred_name: string;
  sex: 'male' | 'female' | null;
  birth_date: string | null;
  status: 'active' | 'inactive';
  updated_at: Generated<Date>;
  created_at: Generated<Date>;
}

export interface AvatarAssetsTable {
  id: string; household_id: string; uploaded_by_member_id: string; purpose: 'member' | 'assistant';
  content_hash: string; storage_key: string; media_type: 'image/webp'; byte_size: Int64;
  width: number; height: number; version: number; status: 'active' | 'superseded'; created_at: Generated<Date>;
}

export interface MemberAvatarSettingsTable {
  id: string; household_id: string; member_id: string; avatar_asset_id: string | null;
  version: number; updated_by_member_id: string; created_at: Generated<Date>; updated_at: Generated<Date>;
}

export interface MemberUiPreferencesTable {
  id: string; household_id: string; member_id: string; assistant_avatar_asset_id: string | null;
  font_scale: 'system' | 'standard' | 'large' | 'extra_large'; version: number;
  created_at: Generated<Date>; updated_at: Generated<Date>;
}

export interface MemberProfileRecordsTable {
  id: string;
  household_id: string;
  member_id: string;
  field_type: string;
  current_version_id: string;
  status: 'active' | 'withdrawn';
  created_at: Generated<Date>;
}

export interface MemberProfileVersionsTable {
  id: string;
  household_id: string;
  profile_record_id: string;
  version_no: number;
  schema_version: number;
  value_json: JsonValue;
  value_type: string;
  normalized_text: Generated<string>;
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  recorded_by_member_id: string;
  source_description: string | null;
  change_reason: string | null;
  created_at: Generated<Date>;
}

export interface InvitationsTable {
  id: string;
  household_id: string;
  member_id: string;
  token_hash: string;
  expires_at: Timestamp;
  used_at: Timestamp | null;
  revoked_at: Timestamp | null;
  revoked_reason: Generated<string | null>;
  created_by_member_id: string;
  created_at: Generated<Date>;
}

export interface MemberCredentialsTable {
  id: string;
  household_id: string;
  member_id: string;
  member_kind: 'login_capable';
  normalized_username: string;
  password_hash: string;
  status: 'active' | 'disabled';
  failed_attempts: Generated<number>;
  locked_until: Timestamp | null;
  auth_epoch: Generated<string>;
  password_updated_at: Timestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface DevicesTable {
  id: string;
  household_id: string;
  member_id: string;
  display_name: string;
  first_seen_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  status: 'active' | 'revoked';
  revoked_at: Timestamp | null;
  revoked_by_member_id: string | null;
  created_at: Generated<Date>;
}

export interface DeviceSessionsTable {
  id: string;
  household_id: string;
  device_id: string;
  member_id: string;
  credential_hash: string;
  issued_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  expires_at: Timestamp;
  revoked_at: Timestamp | null;
  revoked_by_member_id: string | null;
  client_version: string | null;
  security_metadata_json: Generated<JsonValue>;
  created_at: Generated<Date>;
}

export interface ConversationsTable {
  id: string;
  household_id: string;
  owner_member_id: string;
  next_sequence: Generated<string>;
  processing_version: Generated<string>;
  last_message_at: Timestamp | null;
  created_at: Generated<Date>;
}

export interface MessagesTable {
  id: string;
  household_id: string;
  conversation_id: string;
  sequence_no: Int64;
  role: 'user' | 'assistant' | 'system_event';
  operator_member_id: string | null;
  content_type: 'text' | 'audio' | 'image' | 'pdf' | 'link' | 'mixed';
  original_text: string | null;
  reply_to_message_id: string | null;
  assistant_status: 'draft' | 'complete' | 'superseded' | 'failed' | null;
  assistant_visible: Generated<boolean>;
  submitted_via_session_id: string | null;
  client_message_key: string | null;
  created_at: Generated<Date>;
}

export interface MemberEventStreamsTable {
  household_id: string;
  member_id: string;
  last_event_id: Generated<string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface MemberEventsTable {
  event_id: string;
  household_id: string;
  member_id: string;
  event_type: 'message_saved' | 'agent_run_progress' | 'attachment_progress' | 'reply_started' | 'reply_chunk' | 'reply_completed' | 'reply_superseded' | 'confirmation_changed' | 'memory_changed' | 'reminder_changed' | 'tts_changed' | 'resync_required' | 'session_revoked';
  conversation_id: string | null;
  entity_version: string | null;
  schema_version: 1;
  payload_json: JsonValue;
  occurred_at: Generated<Date>;
  expires_at: Date;
  target_connection_id: string | null;
}
export interface ReplyStreamsTable {
  id: string; household_id: string; member_id: string; conversation_id: string; run_id: string; message_id: string;
  processing_version: Int64; rendered_text_sha256: string; status: 'started' | 'completed' | 'superseded'; chunk_count: Generated<number>;
  created_at: Generated<Date>; completed_at: Timestamp | null; superseded_at: Timestamp | null;
}
export interface TtsCachesTable {
  id:string; household_id:string; member_id:string; conversation_id:string; message_id:string; final_text_sha256:string;
  voice:string; format:string; voice_config_version:string; provider_service_version:string;
  status:'pending'|'completed'|'failed'|'superseded'; mime_type:string|null; audio_data:Buffer|null; error_category:string|null;
  created_at:Generated<Date>; completed_at:Timestamp|null; superseded_at:Timestamp|null;
}

export interface AttachmentBlobsTable {
  id: string;
  household_id: string;
  content_hash: string;
  byte_size: Int64;
  detected_media_type: string;
  storage_backend: string;
  storage_key: string;
  storage_status: 'pending' | 'available' | 'failed' | 'missing';
  created_at: Generated<Date>;
}

export interface AttachmentsTable {
  public_version: Generated<string>;
  id: string;
  household_id: string;
  message_id: string | null;
  blob_id: string;
  uploaded_by_member_id: string;
  submitted_via_session_id: string | null;
  client_attachment_key: string | null;
  original_filename: string;
  client_media_type: string | null;
  upload_status: 'pending' | 'uploaded' | 'failed';
  error_category: string | null;
  audio_duration_ms: number | null;
  image_width: number | null;
  image_height: number | null;
  pdf_page_count: number | null;
  created_at: Generated<Date>;
}

export interface AttachmentDerivativesTable {
  id: string;
  household_id: string;
  attachment_id: string | null;
  source_message_id: string | null;
  derivative_type: 'transcription' | 'ocr' | 'document' | 'thumbnail' | 'tts';
  schema_version: number;
  provider_call_id: string | null;
  text_content: string | null;
  blob_id: string | null;
  location_json: JsonValue | null;
  quality_json: JsonValue | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'superseded';
  error_category: string | null;
  superseded_at: Timestamp | null;
  processor_version: string | null;
  processing_version: number | null;
  fingerprint: string | null;
  part_no: number | null;
  created_at: Generated<Date>;
}

export interface AttachmentProcessingPlansTable {
  id: string;
  household_id: string;
  attachment_id: string;
  processing_version: number;
  plan_version: number;
  fingerprint: string;
  kind: 'audio' | 'image' | 'pdf';
  part_count: number;
  plan_json: JsonValue;
  created_at: Generated<Date>;
}

export interface AgentRunsTable {
  public_version: Generated<string>;
  id: string;
  household_id: string;
  conversation_id: string;
  trigger_message_id: string;
  processing_version: Int64;
  status: AgentRunStatus;
  superseded_by_run_id: string | null;
  started_at: Timestamp | null;
  finished_at: Timestamp | null;
  progress_summary_json: JsonValue | null;
  error_category: string | null;
  created_at: Generated<Date>;
}

export interface AgentRunMessagesTable {
  id: string;
  household_id: string;
  run_id: string;
  message_id: string;
  usage_role: 'trigger' | 'merged' | 'recent_context' | 'original_evidence';
  ordinal: number;
  created_at: Generated<Date>;
}

export interface AgentRunTransitionsTable {
  id: string;
  household_id: string;
  run_id: string;
  from_status: AgentRunStatus | null;
  to_status: AgentRunStatus;
  reason_code: string;
  trigger_message_id: string | null;
  task_id: string | null;
  metadata_json: Generated<JsonValue>;
  created_at: Generated<Date>;
}

export interface ProviderCallsTable {
  id: string;
  household_id: string;
  run_id: string | null;
  task_id: string | null;
  provider_type: string;
  provider_config_id: string;
  service_name: string;
  purpose: string;
  attempt_no: number;
  started_at: Generated<Date>;
  finished_at: Timestamp | null;
  duration_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  usage_json: JsonValue | null;
  estimated_cost: Decimal | null;
  currency: string | null;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  http_status: number | null;
  error_category: string | null;
  cancellation_requested: Generated<boolean>;
  request_audit_ref: string | null;
  response_audit_ref: string | null;
  created_at: Generated<Date>;
}

export interface ModelCallsTable {
  id: string;
  household_id: string;
  provider_call_id: string;
  run_id: string | null;
  model_config_version: string;
  context_budget: number;
  input_tokens: number | null;
  output_tokens: number | null;
  turn_no: number;
  output_type: string | null;
  finish_reason: string | null;
  created_at: Generated<Date>;
}

export interface ToolCallsTable {
  id: string;
  household_id: string;
  run_id: string;
  tool_name: string;
  tool_version: number;
  input_schema_version: number;
  arguments_json: JsonValue;
  result_schema_version: number | null;
  result_json: JsonValue | null;
  period_start: Timestamp | null;
  period_end: Timestamp | null;
  freshness_json: JsonValue | null;
  source_ids_json: JsonValue | null;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'superseded';
  error_category: string | null;
  created_at: Generated<Date>;
}

export interface ActionProposalsTable {
  id: string;
  household_id: string;
  run_id: string;
  model_call_id: string;
  action_type: string;
  schema_version: number;
  arguments_json: JsonValue;
  operator_member_id: string;
  idempotency_scope: string;
  idempotency_key: string;
  validation_status: 'pending' | 'valid' | 'rejected' | 'superseded';
  requires_confirmation: boolean;
  error_category: string | null;
  created_at: Generated<Date>;
}

export interface ActionExecutionsTable {
  id: string;
  household_id: string;
  action_proposal_id: string;
  attempt_no: number;
  status: 'running' | 'succeeded' | 'waiting_confirmation' | 'rejected' | 'unknown' | 'failed';
  business_record_type: string | null;
  business_record_id: string | null;
  transaction_ref: string | null;
  external_reconciliation_ref: string | null;
  started_at: Generated<Date>;
  finished_at: Timestamp | null;
  error_category: string | null;
  created_at: Generated<Date>;
}

export interface HealthEventsTable {
  id: string;
  household_id: string;
  event_kind: 'sleep' | 'measurement' | 'diet' | 'exercise' | 'symptom' | 'daily_health' | 'medical' | 'plan';
  event_schema_version: number;
  event_data_json: JsonValue;
  recorded_by_member_id: string;
  occurred_start_at: Timestamp | null;
  occurred_end_at: Timestamp | null;
  time_precision: 'year' | 'month' | 'day' | 'instant' | 'range' | 'unknown';
  original_time_expression: string | null;
  timezone: Generated<string>;
  event_state: 'planned' | 'ongoing' | 'occurred' | 'cancelled';
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  statement_kind: 'self_report' | 'family_report' | 'document_extract' | 'external_data';
  current_revision_no: number;
  superseded_by_event_id: string | null;
  normalized_text: Generated<string>;
  keywords: Generated<string[]>;
  updated_at: Generated<Date>;
  created_at: Generated<Date>;
}

export interface HealthEventRevisionsTable {
  id: string;
  household_id: string;
  health_event_id: string;
  revision_no: number;
  old_state_json: JsonValue | null;
  snapshot_json: JsonValue;
  change_reason: string;
  operator_member_id: string;
  source_item_id: string | null;
  created_at: Generated<Date>;
}

export interface HealthEventMembersTable {
  id: string;
  household_id: string;
  health_event_id: string;
  member_id: string;
  relation_kind: 'subject' | 'participant' | 'observed_subject';
  created_at: Generated<Date>;
}

export interface HealthEventMemberDetailsTable {
  id: string;
  household_id: string;
  health_event_id: string;
  member_id: string;
  detail_schema_version: number;
  detail_json: JsonValue;
  occurred_start_at: Timestamp | null;
  occurred_end_at: Timestamp | null;
  time_precision: 'year' | 'month' | 'day' | 'instant' | 'range' | 'unknown';
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  current_revision_no: number;
  created_at: Generated<Date>;
}

export interface HealthEventRelationsTable {
  id: string;
  household_id: string;
  from_event_id: string;
  to_event_id: string;
  relation_kind: 'member_detail_of' | 'realizes_plan' | 'corrects' | 'possibly_related_to' | 'follow_up_of';
  created_by_member_id: string;
  source_item_id: string;
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  created_at: Generated<Date>;
}

export interface ExaminationReportsTable {
  id: string;
  household_id: string;
  member_id: string;
  report_date: Timestamp;
  institution: string | null;
  report_type: string;
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  current_version_id: string;
  primary_attachment_id: string | null;
  created_at: Generated<Date>;
}

export interface ExaminationReportVersionsTable {
  id: string;
  household_id: string;
  report_id: string;
  version_no: number;
  schema_version: number;
  content_json: JsonValue;
  recorded_by_member_id: string;
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  change_reason: string | null;
  created_at: Generated<Date>;
}

export interface ExaminationItemsTable {
  id: string;
  household_id: string;
  report_id: string;
  member_id: string;
  observed_at: Timestamp;
  original_item_name: string;
  normalized_item_code: string | null;
  original_result_text: string;
  numeric_result: Decimal | null;
  categorical_result: string | null;
  original_unit: string | null;
  normalized_unit: string | null;
  reference_low: Decimal | null;
  reference_high: Decimal | null;
  reference_text: string | null;
  abnormal_flag: string | null;
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  location_json: JsonValue | null;
  current_revision_no: number;
  created_at: Generated<Date>;
}

export interface ExaminationItemRevisionsTable {
  id: string;
  household_id: string;
  examination_item_id: string;
  revision_no: number;
  snapshot_json: JsonValue;
  operator_member_id: string;
  change_reason: string;
  created_at: Generated<Date>;
}

export interface NutritionEstimatesTable {
  id: string;
  household_id: string;
  health_event_id: string;
  provider_call_id: string | null;
  version_no: number;
  estimated_at: Timestamp;
  confidence_description: string;
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  supersedes_estimate_id: string | null;
  created_at: Generated<Date>;
}

export interface NutritionItemsTable {
  id: string;
  household_id: string;
  nutrition_estimate_id: string;
  food_name: string;
  matched_food_code: string | null;
  schema_version: number;
  standard_portion_json: JsonValue;
  actual_intake_json: JsonValue;
  nutrients_json: JsonValue;
  unit: string | null;
  source_item_id: string;
  created_at: Generated<Date>;
}

export interface MemoriesTable {
  id: string;
  household_id: string;
  primary_member_id: string | null;
  memory_type: string;
  current_version_id: string;
  status: 'active' | 'pending' | 'withdrawn' | 'rejected' | 'superseded';
  created_at: Generated<Date>;
}

export interface MemoryVersionsTable {
  id: string;
  household_id: string;
  memory_id: string;
  version_no: number;
  schema_version: number;
  content_json: JsonValue;
  normalized_text: string;
  keywords: Generated<string[]>;
  recorded_by_member_id: string;
  statement_kind: 'self_report' | 'family_report' | 'document_extract' | 'external_data';
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  effective_from: Timestamp | null;
  effective_until: Timestamp | null;
  change_reason: string | null;
  created_at: Generated<Date>;
}

export interface MemoryMembersTable {
  id: string;
  household_id: string;
  memory_id: string;
  member_id: string;
  created_at: Generated<Date>;
}

export interface MemorySuppressionsTable {
  id: string;
  household_id: string;
  member_id: string | null;
  source_fingerprint: string;
  memory_type: string;
  memory_id: string | null;
  action_proposal_id: string | null;
  reason: string;
  created_at: Generated<Date>;
}

export interface FamilyKnowledgeTable {
  id: string;
  household_id: string;
  current_version_id: string;
  knowledge_type: string;
  status: 'active' | 'pending' | 'withdrawn' | 'rejected' | 'superseded';
  created_at: Generated<Date>;
}

export interface FamilyKnowledgeVersionsTable {
  id: string;
  household_id: string;
  family_knowledge_id: string;
  version_no: number;
  schema_version: number;
  content_json: JsonValue;
  normalized_text: string;
  keywords: Generated<string[]>;
  recorded_by_member_id: string;
  confirmation_status: 'candidate' | 'pending_confirmation' | 'effective' | 'rejected' | 'withdrawn';
  sharing_intent: 'explicit_user_request' | 'admin_operation';
  effective_from: Timestamp | null;
  effective_until: Timestamp | null;
  change_reason: string | null;
  created_at: Generated<Date>;
}

export interface FamilyKnowledgeApplicableMembersTable {
  id: string;
  household_id: string;
  family_knowledge_id: string;
  member_id: string;
  created_at: Generated<Date>;
}

export interface ConfirmationRequestsTable {
  public_version: Generated<string>;
  id: string;
  household_id: string;
  conversation_id: string;
  operator_member_id: string;
  object_type: string;
  candidate_object_id: string;
  reason: 'critical_fact' | 'ambiguous_member' | 'ambiguous_time' | 'conflict' | 'reminder_creation';
  schema_version: number;
  display_snapshot_json: JsonValue;
  status: 'pending' | 'confirmed' | 'modified' | 'rejected' | 'expired' | 'superseded';
  responded_at: Timestamp | null;
  expires_at: Timestamp | null;
  response_message_id: string | null;
  created_at: Generated<Date>;
}

export interface RemindersTable {
  id: string;
  household_id: string;
  created_by_member_id: string;
  recipient_member_id: string;
  content: string;
  timezone: string;
  scheduled_at: Timestamp | null;
  recurrence_schema_version: number | null;
  recurrence_rule_json: JsonValue | null;
  status: 'pending_confirmation' | 'active' | 'paused' | 'cancelled' | 'completed';
  current_version_id: string;
  next_trigger_at: Timestamp | null;
  updated_at: Generated<Date>;
  created_at: Generated<Date>;
}

export interface ReminderVersionsTable {
  id: string;
  household_id: string;
  reminder_id: string;
  version_no: number;
  schema_version: number;
  content: string;
  timezone: string;
  scheduled_at: Timestamp | null;
  recurrence_rule_json: JsonValue | null;
  recorded_by_member_id: string;
  change_reason: string | null;
  created_at: Generated<Date>;
}

export interface ReminderInstancesTable {
  id: string;
  household_id: string;
  reminder_id: string;
  reminder_version: number;
  scheduled_at: Timestamp;
  status: 'pending' | 'triggered' | 'completed' | 'snoozed' | 'cancelled';
  snoozed_from_instance_id: string | null;
  trigger_key: string;
  triggered_at: Timestamp | null;
  completed_at: Timestamp | null;
  local_scheduled_at: string | null;
  delivery_mode: 'notify' | 'silent' | null;
  public_version: Generated<string>;
  created_at: Generated<Date>;
}

export interface ReminderInstanceActionsTable { id: string; household_id: string; recipient_member_id: string; reminder_instance_id: string; action_key: string; action: 'complete'|'snooze'; requested_scheduled_at: Date|null; result_instance_id: string|null; created_at: Generated<Date>; }

export interface PushSubscriptionsTable {
  id: string;
  household_id: string;
  device_session_id: string;
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth_secret: string;
  status: 'active' | 'revoked' | 'expired';
  revoked_at: Timestamp | null;
  created_at: Generated<Date>;
}

export interface PushAttemptsTable {
  id: string;
  household_id: string;
  reminder_instance_id: string;
  device_id: string;
  push_subscription_id: string;
  provider_call_id: string | null;
  provider_request_id: string | null;
  attempt_no: number;
  status: 'prepared' | 'sending' | 'accepted' | 'failed' | 'unknown';
  error_category: string | null;
  started_at: Generated<Date>;
  finished_at: Timestamp | null;
  created_at: Generated<Date>;
}

export interface ProcessingBatchesTable {
  id: string;
  household_id: string;
  conversation_id: string;
  start_sequence_no: Int64;
  end_sequence_no: Int64;
  split_reason: 'idle_window' | 'message_count' | 'token_count' | 'daily_catch_up';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'superseded';
  processing_version: number;
  run_id: string | null;
  completed_at: Timestamp | null;
  created_at: Generated<Date>;
}

export interface TopicsTable {
  id: string;
  household_id: string;
  conversation_id: string;
  normalized_title: string;
  status: 'active' | 'closed' | 'superseded';
  created_at: Generated<Date>;
}

export interface TopicMembersTable {
  id: string;
  household_id: string;
  topic_id: string;
  member_id: string;
  created_at: Generated<Date>;
}

export interface MessageTopicsTable {
  id: string;
  household_id: string;
  message_id: string;
  topic_id: string;
  model_version: string;
  confidence_description: string | null;
  created_at: Generated<Date>;
}

export interface SummariesTable {
  id: string;
  household_id: string;
  summary_kind: 'processing_batch' | 'topic' | 'member_period' | 'run_progress';
  conversation_id: string | null;
  member_id: string | null;
  processing_batch_id: string | null;
  topic_id: string | null;
  schema_version: number;
  body: string;
  index_json: JsonValue;
  normalized_text: Generated<string>;
  keywords: Generated<string[]>;
  period_start: Timestamp | null;
  period_end: Timestamp | null;
  start_sequence_no: Int64 | null;
  end_sequence_no: Int64 | null;
  model_call_id: string | null;
  run_id: string | null;
  status: 'active' | 'expired' | 'failed';
  generated_at: Generated<Date>;
  created_at: Generated<Date>;
}

export interface SummaryMembersTable {
  id: string;
  household_id: string;
  summary_id: string;
  member_id: string;
  created_at: Generated<Date>;
}

export interface SummaryDependenciesTable {
  id: string;
  household_id: string;
  summary_id: string;
  health_event_id: string | null;
  health_event_revision_no: number | null;
  memory_version_id: string | null;
  profile_version_id: string | null;
  family_knowledge_version_id: string | null;
  examination_report_version_id: string | null;
  examination_item_id: string | null;
  examination_item_revision_no: number | null;
  reminder_version_id: string | null;
  dependency_summary_id: string | null;
  created_at: Generated<Date>;
}

export interface TaskRecordsTable {
  id: string;
  household_id: string;
  task_type: string;
  schema_version: number;
  payload_json: JsonValue;
  target_type: string;
  target_id: string;
  idempotency_key: string;
  status: 'pending_publish' | 'publishing' | 'queued' | 'running' | 'waiting_retry' | 'waiting_reconciliation' | 'succeeded' | 'failed_terminal' | 'cancelled' | 'superseded';
  boss_job_id: string | null;
  attempt_count: Generated<number>;
  scheduled_at: Generated<Date>;
  started_at: Timestamp | null;
  finished_at: Timestamp | null;
  error_category: string | null;
  progress_summary_json: JsonValue | null;
  cancellation_requested_at: Timestamp | null;
  lease_worker_id: string | null;
  lease_version: Generated<number>;
  lease_expires_at: Timestamp | null;
  request_fingerprint: string | null;
  result_summary_json: JsonValue | null;
  updated_at: Generated<Date>;
  publish_claim_id: string | null;
  publish_claimed_at: Timestamp | null;
  created_at: Generated<Date>;
}

export interface TaskAttemptsTable { id:string; household_id:string; task_record_id:string; attempt_no:number; lease_version:number; worker_id:string; status:'running'|'succeeded'|'retryable_failure'|'terminal_failure'|'cancelled'|'superseded'|'stale'; started_at:Generated<Date>; heartbeat_at:Generated<Date>; finished_at:Timestamp|null; error_category:string|null; }

export interface IdempotencyRecordsTable {
  id: string;
  household_id: string;
  scope: string;
  idempotency_key: string;
  request_fingerprint: string;
  status: 'processing' | 'succeeded' | 'failed' | 'unknown';
  business_record_type: string | null;
  business_record_id: string | null;
  response_summary_json: JsonValue | null;
  expires_at: Timestamp | null;
  expiry_policy: string;
  created_at: Generated<Date>;
}

export interface AuditEventsTable {
  id: string;
  household_id: string;
  operator_member_id: string | null;
  system_subject: string | null;
  operation_type: string;
  target_type: string;
  target_id: string;
  reason: string | null;
  source_item_id: string | null;
  run_id: string | null;
  before_version_id: string | null;
  after_version_id: string | null;
  metadata_json: Generated<JsonValue>;
  created_at: Generated<Date>;
}

export interface DailyMemberActivityTable {
  id: string;
  household_id: string;
  member_id: string;
  local_date: string;
  first_run_id: string;
  created_at: Generated<Date>;
}

export interface SourceItemsTable {
  id: string;
  household_id: string;
  source_kind: 'message' | 'attachment' | 'attachment_derivative' | 'tool_result' | 'user_confirmation' | 'admin_operation';
  message_id: string | null;
  attachment_id: string | null;
  attachment_derivative_id: string | null;
  tool_call_id: string | null;
  audit_event_id: string | null;
  location_json: JsonValue | null;
  created_at: Generated<Date>;
}

export interface HealthEventSourcesTable {
  id: string;
  household_id: string;
  health_event_id: string;
  source_item_id: string;
  usage_role: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  created_at: Generated<Date>;
}

export interface MemoryVersionSourcesTable {
  id: string;
  household_id: string;
  memory_version_id: string;
  source_item_id: string;
  usage_role: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  created_at: Generated<Date>;
}

export interface ProfileVersionSourcesTable {
  id: string;
  household_id: string;
  profile_version_id: string;
  source_item_id: string;
  usage_role: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  created_at: Generated<Date>;
}

export interface ExaminationReportSourcesTable {
  id: string;
  household_id: string;
  report_id: string;
  source_item_id: string;
  usage_role: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  created_at: Generated<Date>;
}

export interface ExaminationItemSourcesTable {
  id: string;
  household_id: string;
  examination_item_id: string;
  source_item_id: string;
  usage_role: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  created_at: Generated<Date>;
}

export interface FamilyKnowledgeVersionSourcesTable {
  id: string;
  household_id: string;
  family_knowledge_version_id: string;
  source_item_id: string;
  usage_role: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  created_at: Generated<Date>;
}

export interface ReminderSourcesTable {
  id: string;
  household_id: string;
  reminder_id: string;
  source_item_id: string;
  usage_role: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data';
  created_at: Generated<Date>;
}

export interface SummarySourcesTable {
  id: string;
  household_id: string;
  summary_id: string;
  source_item_id: string | null;
  health_event_id: string | null;
  source_summary_id: string | null;
  usage_role: 'original_statement' | 'attachment_evidence' | 'user_confirmation' | 'correction_basis' | 'external_data' | 'summary_basis';
  created_at: Generated<Date>;
}

export interface DatabaseSchema {
  households: HouseholdsTable;
  members: MembersTable;
  member_relationships: { household_id: string; subject_id: string; relative_id: string; kind: 'parent' | 'spouse' };
  member_aliases: { household_id: string; speaker_id: string; target_id: string; alias: string };
  avatar_assets: AvatarAssetsTable;
  member_avatar_settings: MemberAvatarSettingsTable;
  member_ui_preferences: MemberUiPreferencesTable;
  member_profile_records: MemberProfileRecordsTable;
  member_profile_versions: MemberProfileVersionsTable;
  invitations: InvitationsTable;
  member_credentials: MemberCredentialsTable;
  devices: DevicesTable;
  device_sessions: DeviceSessionsTable;
  conversations: ConversationsTable;
  messages: MessagesTable;
  message_favorites: { household_id: string; member_id: string; conversation_id: string; message_id: string };
  member_event_streams: MemberEventStreamsTable;
  member_events: MemberEventsTable;
  reply_streams: ReplyStreamsTable;
  tts_caches: TtsCachesTable;
  attachment_blobs: AttachmentBlobsTable;
  attachments: AttachmentsTable;
  attachment_derivatives: AttachmentDerivativesTable;
  attachment_processing_plans: AttachmentProcessingPlansTable;
  agent_runs: AgentRunsTable;
  agent_run_messages: AgentRunMessagesTable;
  agent_run_transitions: AgentRunTransitionsTable;
  provider_calls: ProviderCallsTable;
  model_calls: ModelCallsTable;
  tool_calls: ToolCallsTable;
  action_proposals: ActionProposalsTable;
  action_executions: ActionExecutionsTable;
  health_events: HealthEventsTable;
  health_event_revisions: HealthEventRevisionsTable;
  health_event_members: HealthEventMembersTable;
  health_event_member_details: HealthEventMemberDetailsTable;
  health_event_relations: HealthEventRelationsTable;
  examination_reports: ExaminationReportsTable;
  examination_report_versions: ExaminationReportVersionsTable;
  examination_items: ExaminationItemsTable;
  examination_item_revisions: ExaminationItemRevisionsTable;
  nutrition_estimates: NutritionEstimatesTable;
  nutrition_items: NutritionItemsTable;
  memories: MemoriesTable;
  memory_versions: MemoryVersionsTable;
  memory_members: MemoryMembersTable;
  memory_suppressions: MemorySuppressionsTable;
  family_knowledge: FamilyKnowledgeTable;
  family_knowledge_versions: FamilyKnowledgeVersionsTable;
  family_knowledge_applicable_members: FamilyKnowledgeApplicableMembersTable;
  confirmation_requests: ConfirmationRequestsTable;
  reminders: RemindersTable;
  reminder_versions: ReminderVersionsTable;
  reminder_instances: ReminderInstancesTable;
  reminder_instance_actions: ReminderInstanceActionsTable;
  push_subscriptions: PushSubscriptionsTable;
  push_attempts: PushAttemptsTable;
  processing_batches: ProcessingBatchesTable;
  topics: TopicsTable;
  topic_members: TopicMembersTable;
  message_topics: MessageTopicsTable;
  summaries: SummariesTable;
  summary_members: SummaryMembersTable;
  summary_dependencies: SummaryDependenciesTable;
  task_records: TaskRecordsTable;
  task_attempts: TaskAttemptsTable;
  idempotency_records: IdempotencyRecordsTable;
  audit_events: AuditEventsTable;
  daily_member_activity: DailyMemberActivityTable;
  source_items: SourceItemsTable;
  health_event_sources: HealthEventSourcesTable;
  memory_version_sources: MemoryVersionSourcesTable;
  profile_version_sources: ProfileVersionSourcesTable;
  examination_report_sources: ExaminationReportSourcesTable;
  examination_item_sources: ExaminationItemSourcesTable;
  family_knowledge_version_sources: FamilyKnowledgeVersionSourcesTable;
  reminder_sources: ReminderSourcesTable;
  summary_sources: SummarySourcesTable;
}
