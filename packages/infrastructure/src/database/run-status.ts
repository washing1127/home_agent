/** Shared TypeScript and runtime vocabulary for runs and their immutable transitions. */
export const AGENT_RUN_STATUSES = [
  'queued', 'preparing_inputs', 'assembling_context', 'calling_model',
  'executing_tools', 'validating_actions', 'executing_actions', 'composing_response',
  'completed', 'completed_needs_confirmation', 'superseded', 'cancelled',
  'failed_retryable', 'failed_terminal',
] as const;
export type AgentRunStatus = typeof AGENT_RUN_STATUSES[number];
