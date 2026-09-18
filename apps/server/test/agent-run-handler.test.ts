import { expect, test } from 'vitest';
import { FakeAgentStore } from '../../../packages/application/test/support/agent-store';
import { IDS } from '../../../packages/application/test/support/fake-unit-of-work';
import { AgentRunCoordinator } from '../../../packages/application/src/agent/run-coordinator';
import type { TaskExecutionContext } from '../../../packages/application/src/tasks/task-registry';
const context: TaskExecutionContext = { signal: new AbortController().signal, attempt: 1, deadline: new Date('2099-01-01'), async heartbeat() {}, async assertCurrent() {} };
test('Agent任务处理器校验持久运行的触发消息和处理版本，再执行核心编排', async () => {
  const path = '../src/modules/agent/agent-run-handler'; const module = await import(path).catch(() => undefined) as typeof import('../src/modules/agent/agent-run-handler') | undefined;
  expect(module, 'Agent Run handler must exist').toBeDefined();
  const store = new FakeAgentStore(), coordinator = new AgentRunCoordinator({ store, model: { async invoke() { throw new Error('should not invoke'); } } });
  const handler = module!.createAgentRunHandler({ store, coordinator });
  await expect(handler.execute({ runId: IDS.run, messageId: IDS.message, processingVersion: '2' }, { ...context, householdId: IDS.household })).rejects.toMatchObject({ code: 'AGENT_TASK_BINDING_INVALID' });
  expect(store.history).toHaveLength(0);
});

test('Agent核心任务在agent队列注册，验证后的信封家庭身份送入处理器', async () => {
  const { createTaskRegistry, TaskDispatcher } = await import('../../../packages/application/src/tasks/task-registry');
  const { registerAgentRunHandler } = await import('../src/modules/agent/agent-run-handler');
  expect(registerAgentRunHandler).toBeDefined();
  const store = new FakeAgentStore(), coordinator = new AgentRunCoordinator({ store, model: { async invoke() { return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '虚构查询结果', receiptRefs: [], evidenceRefs: [] } }; } } });
  const registry = createTaskRegistry(); registerAgentRunHandler(registry, { store, coordinator });
  const outcome = await new TaskDispatcher(registry).dispatch({ protocol: 'home-health-agent/task/v1', taskName: 'agent.run/v1', schemaVersion: 1, taskRecordId: IDS.run, householdId: IDS.household, payload: { runId: IDS.run, messageId: IDS.message, processingVersion: '1' }, createdAt: '2026-09-18T00:00:00Z', configSnapshotId: 'test', trace: {} }, context);
  expect(outcome.status).toBe('succeeded'); expect(store.responses).toHaveLength(1);
});
