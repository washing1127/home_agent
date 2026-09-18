import { expect, test } from 'vitest';
import { Type } from '@sinclair/typebox';
import { MODEL_TURN_PROTOCOL, parseModelTurnOutput } from '../../contracts/src/model-turn';
import { StrictObject } from '../../contracts/src/common';
import { fixture, ACTOR, IDS, NOW, newId } from './support/fake-unit-of-work';
import { references } from '../src/agent/types';

import { runContext, proposal } from './support/agent';
const envelope = (proposals: unknown[]) => ({ protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals });

test('模型输出三选一且拒绝未知名称、字段与身份伪造', () => {
  const run = runContext();
  for (const changed of [ { ...proposal(), actor: ACTOR }, { ...proposal(), operatorMemberId: IDS.actor }, { ...proposal(), householdId: IDS.household }, { ...proposal(), runId: IDS.run }, { ...proposal(), action: 'database.write' } ]) expect(() => parseModelTurnOutput(envelope([changed]), references(run))).toThrow();
  expect(() => parseModelTurnOutput({ ...envelope([proposal()]), requests: [] }, references(run))).toThrow();
});
test('拒绝伪造成员、来源与目标引用', () => {
  const run = runContext();
  for (const changed of [{ ...proposal(), sourceRefs: [IDS.source] }, { ...proposal(), payload: { ...proposal().payload, relatedMemberRefs: [IDS.foreignMember] } }, { ...proposal(), payload: { ...proposal().payload, relatedEventRef: 'forged' } }]) expect(() => parseModelTurnOutput(envelope([changed]), references(run))).toThrow();
});
test('动作调用真实业务服务，可信身份与来源由运行注入，重放不产生重复事件', async () => {
  const path = '../src/actions/executor';
  const module = await import(path).catch(() => undefined) as typeof import('../src/actions/executor') | undefined;
  expect(module, 'ActionExecutor must exist').toBeDefined();
  const db = fixture(); const run = runContext();
  const executor = new module!.ActionExecutor({ services: () => ({ unitOfWork: db.run, now: () => NOW, newId }) });
  const first = await executor.executeBatch(run, [proposal()]);
  expect(first[0]?.status).toBe('succeeded');
  expect(first[0]?.result?.objectRef).not.toBe(db.rows('health_events')[0]?.id);
  await executor.executeBatch(run, [proposal()]);
  expect(db.rows('health_events')).toHaveLength(1);
  expect(db.rows('health_events')[0]?.recordedByMemberId).toBe(IDS.actor);
  expect(db.rows('health_event_members')[0]?.memberId).toBe(IDS.child);
});
test('注册表拒绝写工具，执行器验证工具暴露和参数临时成员引用', async () => {
  const path = '../src/tools/registry'; const tools = await import(path).catch(() => undefined) as typeof import('../src/tools/registry') | undefined;
  expect(tools, 'Tool registry must exist').toBeDefined();
  const registry = new tools!.AgentToolRegistry();
  const definition = { name: 'test.read', version: 1, sideEffect: 'read_only' as const, inputSchema: StrictObject({ memberRef: Type.String() }), outputSchema: StrictObject({ count: Type.Integer() }), execute: async () => ({ data: { count: 1 }, evidenceRefs: [] }) };
  expect(() => registry.register({ ...definition, sideEffect: 'write' } as unknown as typeof definition)).toThrow();
  registry.register(definition);
  const executorPath = '../src/tools/executor'; const { ToolExecutor } = await import(executorPath) as typeof import('../src/tools/executor');
  const executor = new ToolExecutor(registry);
  const request = { requestKey: 'lookup', tool: 'test.read', toolVersion: 1, arguments: { memberRef: 'forged' }, reasonCode: 'lookup' };
  await expect(executor.executeBatch(runContext(), [request])).rejects.toMatchObject({ code: 'MEMBER_REFERENCE_INVALID' });
  await expect(executor.executeBatch(runContext(), [{ ...request, tool: 'unknown' }])).rejects.toMatchObject({ code: 'TOOL_NOT_ALLOWED' });
});

test.each(['natural_language', 'button'] as const)('关键事实通过 %s 同一确认服务审批，重试保持一次正式版本', async origin => {
  const { ActionExecutor } = await import('../src/actions/executor');
  const { responseCommand } = await import('./support/commands');
  const db = fixture(), run = runContext(); run.allowedActions.add('memory.propose');
  const executor = new ActionExecutor({ services: () => ({ unitOfWork: db.run, now: () => NOW, newId }) });
  const candidate = await executor.executeBatch(run, [{ proposalKey: 'critical', action: 'memory.propose', actionVersion: 1, sourceRefs: ['source'], payload: { relatedMemberRefs: ['child'], memoryKind: 'health_fact', sensitivity: 'critical', contentSchemaVersion: 1, content: { fieldType: 'allergy', text: '虚构过敏信息' } } }]);
  expect(candidate[0]?.status).toBe('needs_confirmation');
  const confirmationRef = candidate[0]!.confirmation!.confirmationRef;
  const response = responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: run.confirmationRefs.get(confirmationRef)!, decision: 'approve' } });
  const next = { ...run, receipts: [], triggerMessageId: response.sourceMessageId, evidenceRefs: new Map([['response-source', response.proposal.sourceRefs[0]!]]) };
  const proposal = { proposalKey: 'confirmation', action: 'confirmation.resolve' as const, actionVersion: 1 as const, sourceRefs: ['response-source'], payload: { confirmationRef, decision: 'approve' as const } };
  expect((await executor.resolveConfirmation(next, proposal, origin))[0]?.status).toBe('succeeded');
  await executor.resolveConfirmation(next, proposal, origin);
  expect(db.rows('memories')[0]?.status).toBe('active'); expect(db.rows('memory_versions')).toHaveLength(2); expect(db.rows('confirmation_requests')[0]?.status).toBe('confirmed');
});
test('业务事务提交检查失败时回滚所有事件、来源、幂等结果', async () => {
  const { ActionExecutor } = await import('../src/actions/executor'); const { SafeError } = await import('../../contracts/src/errors');
  const db = fixture(), run = runContext();
  const executor = new ActionExecutor({ services: () => ({ newId, now: () => NOW, unitOfWork: async work => db.run(async repositories => { await work(repositories); throw new SafeError({ code: 'RUN_SUPERSEDED', category: 'cancelled', retryable: false, userMessage: '已取代' }); }) }) });
  expect((await executor.executeBatch(run, [proposal()]))[0]?.status).toBe('rejected');
  expect(db.rows('health_events')).toHaveLength(0); expect(db.rows('health_event_sources')).toHaveLength(0); expect(db.rows('idempotency_records')).toHaveLength(0);
});
