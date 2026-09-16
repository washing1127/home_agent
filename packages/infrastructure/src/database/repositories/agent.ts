import { type Executor, mutableRepository, appendRepository } from './base';
export function createAgentRepositories(database: Executor) {
  return {
    agentRuns: mutableRepository(database, 'agent_runs', ["status", "supersededByRunId", "startedAt", "finishedAt", "progressSummaryJson", "errorCategory"]),
    agentRunMessages: appendRepository(database, 'agent_run_messages'),
    agentRunTransitions: appendRepository(database, 'agent_run_transitions'),
    providerCalls: mutableRepository(database, 'provider_calls', ["status", "finishedAt", "durationMs", "inputTokens", "outputTokens", "usageJson", "estimatedCost", "currency", "httpStatus", "errorCategory", "cancellationRequested", "responseAuditRef"]),
    modelCalls: mutableRepository(database, 'model_calls', ["inputTokens", "outputTokens", "outputType", "finishReason"]),
    toolCalls: mutableRepository(database, 'tool_calls', ["resultSchemaVersion", "resultJson", "periodStart", "periodEnd", "freshnessJson", "sourceIdsJson", "status", "errorCategory"]),
    actionProposals: mutableRepository(database, 'action_proposals', ["validationStatus", "errorCategory"]),
    actionExecutions: mutableRepository(database, 'action_executions', ["status", "businessRecordType", "businessRecordId", "transactionRef", "externalReconciliationRef", "finishedAt", "errorCategory"]),
  };
}
