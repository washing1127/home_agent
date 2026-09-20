import { AgentRunTaskPayloadSchema, parseOrThrow, SafeError, UUIDSchema } from '@home-health/contracts';
import type { AgentRunCoordinator } from '../../../../../packages/application/src/agent/run-coordinator';
import type { AgentRunStore } from '../../../../../packages/application/src/agent/types';
import type { TaskExecutionContext, TaskOutcome } from '../../../../../packages/application/src/tasks/task-registry';

export function createAgentRunHandler(dependencies: { store: AgentRunStore; coordinator: AgentRunCoordinator }) {
  return { async execute(value: unknown, context: TaskExecutionContext): Promise<TaskOutcome> {
    const input = parseOrThrow(AgentRunTaskPayloadSchema, value);
    const householdId = parseOrThrow(UUIDSchema, context.householdId);
    // The Coordinator owns the first checkpoint so a persisted cancellation can close a published reply.
    // Loading and validating the binding is read-only; all execution still passes its lease checks.
    const run = await dependencies.store.load(householdId, input.runId);
    if (run.processingVersion !== input.processingVersion || run.triggerMessageId !== input.messageId) throw new SafeError({ code: 'AGENT_TASK_BINDING_INVALID', category: 'permission', retryable: false, userMessage: '任务与运行记录不匹配。' });
    const outcome = await dependencies.coordinator.execute(householdId, input.runId, { signal: context.signal, checkpoint: context.assertCurrent, finalAttempt: context.attempt >= 3, ...(context.lease ? { lease: context.lease } : {}) });
    if (outcome.status === 'superseded' || outcome.status === 'cancelled') return { status: outcome.status };
    if (outcome.status === 'completed' || outcome.status === 'completed_needs_confirmation') return { status: 'succeeded', value: { runId: input.runId, status: outcome.status } };
    return { status: outcome.status === 'failed_retryable' ? 'failed_retryable' : 'failed_terminal', error: new SafeError({ code: 'AGENT_RUN_FAILED', category: 'internal', retryable: outcome.status === 'failed_retryable', userMessage: '处理暂时未完成。' }) };
  } };
}

export function registerAgentRunHandler(registry: import('../../../../../packages/application/src/tasks/task-registry').TaskRegistry, dependencies: { store: AgentRunStore; coordinator: AgentRunCoordinator }): void {
  registry.register({ taskName: 'agent.run/v1', queueName: 'agent', payloadSchema: AgentRunTaskPayloadSchema, policy: { executionTimeoutSeconds: 60, maxAttempts: 3, retryDelaysSeconds: [5, 30, 120], progressMinIntervalSeconds: 1 }, handler: createAgentRunHandler(dependencies) });
}
