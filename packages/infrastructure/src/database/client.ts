import { Kysely, PostgresDialect } from 'kysely';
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

/** Internal connection factory. Never handed to application code or Agent Core. */
export function createKysely(connectionString: string): Kysely<DatabaseSchema> {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Invalid PostgreSQL URL');
  return new Kysely<DatabaseSchema>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5_000 }) }) });
}
export function createDatabase(connectionString: string) {
  const db = createKysely(connectionString);
  return {
    households: { create: (input: Parameters<typeof insert<'households'>>[3]) => insert(db, 'households', null, input) },
    repositories: createRepositories(db),
    unitOfWork: createUnitOfWork(db),
    auth: createAuthStore(db),
    attachmentStore: createAttachmentStore(db),
    messageStore: createReliableMessageStore(db),
    taskRecovery: createTaskRecoveryStore(db),
    taskRuntime: createTaskRuntimeStore(db),
    providerCallAudit: createProviderCallAuditStore(db),
    agentRuns: createAgentRunStore(db),
    agentModelAudit: createAgentModelAuditStore(db),
    retrieval: createRetrievalRepository(db),
    summaries: createSummaryStore(db),
    attachmentProcessing: createAttachmentProcessingStore(db),
    close: () => db.destroy(),
  };
}
export type Database = ReturnType<typeof createDatabase>;
