import { createScaleStore } from './scale-store';
import { createFamilyHttpStore } from './family-http-store';
import {createFoodCatalogCacheStore} from './food-catalog-cache-store';
import { Kysely, PostgresDialect } from 'kysely';
import { randomBytes } from 'node:crypto';
import { v7 } from 'uuid';
import pg from 'pg';
import type { DatabaseSchema } from './schema';
import { createRepositories } from './repositories';
import { insert } from './repositories/base';
import { createUnitOfWork } from './transaction';
import { createAuthStore } from './auth-store';
import { createAttachmentStore, createReliableMessageStore } from './ingress-store';
import { createTaskRecoveryStore } from '../tasks/task-recovery-store';
import { createTaskRuntimeStore } from '../tasks/task-runtime-store';
import { createAgentModelAuditStore } from './agent-model-audit-store';
import { createAgentRunStore } from './agent-run-store';
import { createProviderCallAuditStore } from './provider-call-audit-store';
import { createRetrievalRepository } from './retrieval-repository';
import { createSummaryStore } from './summary-store';
import { createAttachmentProcessingStore } from './attachment-processing-store';
import { createMemberEventStore } from './event-store';
import { createQueryStore, type QueryStoreHooks } from './query-store';
import { createMemberEventWakeups } from './member-event-wakeups';
import { createTtsStore } from './tts-store';
import { createReminderSchedulingStore } from './reminder-scheduling-store';
import { createPushDeliveryStore } from './push-delivery-store';
import { createConfirmationHttpStore } from './confirmation-http-store';
import { createAdminOperationsStore } from './admin-operations-store';
import { createUiPreferencesHttpStore } from './ui-preferences-store';
import { createMemoryHttpStore } from './memory-http-store';
import { createUiPreferencesService } from '@home-health/application';

/** Internal connection factory. Never handed to application code or Agent Core. */
export function createKysely(connectionString: string): Kysely<DatabaseSchema> {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Invalid PostgreSQL URL');
  return new Kysely<DatabaseSchema>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5_000 }) }) });
}
export function createDatabase(connectionString: string, options: { queryCursorSecret?: string; queryHooks?: QueryStoreHooks } = {}) {
  const db = createKysely(connectionString);
  const memberEventWakeups=createMemberEventWakeups(connectionString);
  const pushDelivery=createPushDeliveryStore(connectionString);
  const repositories=createRepositories(db),unitOfWork=createUnitOfWork(db);
  return {
    households: { create: (input: Parameters<typeof insert<'households'>>[3]) => insert(db, 'households', null, input) },
    repositories,
    unitOfWork,
    uiPreferences: createUiPreferencesService({unitOfWork,newId:v7,now:()=>new Date()}),
    uiPreferencesHttp: createUiPreferencesHttpStore(db),
    scale: createScaleStore(db),
    familyHttp: createFamilyHttpStore(db),
    memoryHttp: createMemoryHttpStore(db),
    auth: createAuthStore(db),
    attachmentStore: createAttachmentStore(db),
    messageStore: createReliableMessageStore(db),
    taskRecovery: createTaskRecoveryStore(db),
    taskRuntime: createTaskRuntimeStore(db),
    providerCallAudit: createProviderCallAuditStore(db),
    foodCatalogCache: createFoodCatalogCacheStore(db),
    agentRuns: createAgentRunStore(db),
    agentModelAudit: createAgentModelAuditStore(db),
    retrieval: createRetrievalRepository(db),
    summaries: createSummaryStore(db),
    attachmentProcessing: createAttachmentProcessingStore(db),
    memberEvents: createMemberEventStore(db),
    memberEventWakeups,
    tts: createTtsStore(db),
    reminderScheduling: createReminderSchedulingStore(db),
    pushDelivery,
    confirmationHttp: createConfirmationHttpStore(db),
    adminOperations: createAdminOperationsStore(db),
    queries: createQueryStore(db, options.queryCursorSecret ?? randomBytes(32).toString('base64url'), options.queryHooks),
    close: async () => { await memberEventWakeups.close(); await pushDelivery.close(); await db.destroy(); },
  };
}
export type Database = ReturnType<typeof createDatabase>;
