import { expect, test } from 'vitest';
import { Type } from '@sinclair/typebox';
import { AgentToolRegistry } from '../src/tools/registry';
import { ToolExecutor } from '../src/tools/executor';
import { runContext } from './support/agent';
import { SafeError } from '../../contracts/src/errors';
const request = { requestKey: 'first', tool: 'test.read', toolVersion: 1, arguments: {}, reasonCode: 'test' };
const definition = { name: 'test.read', version: 1, sideEffect: 'read_only' as const, inputSchema: Type.Object({}, { additionalProperties: false }), outputSchema: Type.Object({ value: Type.Integer() }, { additionalProperties: false }) };
test('重复工具请求复用第一次结果，继续无依据重复时停止循环', async () => {
  const registry = new AgentToolRegistry(); let calls = 0;
  registry.register({ ...definition, async execute() { calls++; return { data: { value: 1 }, evidenceRefs: [] }; } });
  const executor = new ToolExecutor(registry), run = runContext();
  const initial = await executor.executeBatch(run, [request]);
  const repeat = await executor.executeBatch(run, [{ ...request, requestKey: 'second' }]);
  expect(repeat[0]).toMatchObject({ status: 'succeeded', requestKey: 'second', toolCallRef: initial[0]?.toolCallRef }); expect(calls).toBe(1);
  await expect(executor.executeBatch(run, [{ ...request, requestKey: 'third' }])).rejects.toMatchObject({ code: 'TOOL_LOOP_DETECTED' });
});
test('每个工具开始前检查版本，首个工具期间失效后不启动后续工具', async () => {
  const registry = new AgentToolRegistry(); let stale = false, calls = 0;
  registry.register({ ...definition, async execute() { calls++; stale = true; return { data: { value: 1 }, evidenceRefs: [] }; } });
  const run = runContext(); run.assertCurrent = async () => { if (stale) throw new SafeError({ code: 'RUN_SUPERSEDED', category: 'cancelled', retryable: false, userMessage: '已取代' }); };
  await expect(new ToolExecutor(registry).executeBatch(run, [request, { ...request, requestKey: 'next' }])).rejects.toMatchObject({ code: 'RUN_SUPERSEDED' }); expect(calls).toBe(1);
});
test('循环依赖在任何工具执行前拒绝', async () => {
  const registry = new AgentToolRegistry(); registry.register({ ...definition, async execute() { throw new Error('must not execute'); } });
  await expect(new ToolExecutor(registry).executeBatch(runContext(), [{ ...request, dependsOn: ['second'] }, { ...request, requestKey: 'second', dependsOn: ['first'] }])).rejects.toMatchObject({ code: 'TOOL_DEPENDENCY_INVALID' });
});

test('I6 不响应取消的工具仍被截止时间终止等待，迟到结果不生效', async () => {
  const registry = new AgentToolRegistry(); registry.register({ ...definition, async execute() { return new Promise(() => {}); } });
  const run = runContext(); run.deadlineAt = new Date(Date.now() + 20);
  const result = await Promise.race([new ToolExecutor(registry).executeBatch(run, [request]).then(() => 'completed', error => error.code as string), new Promise<string>(resolve => setTimeout(() => resolve('hung'), 80))]);
  expect(result).toBe('RUN_TIMEOUT');
});
test('工具预算计算实际调用次数，过期同指纹不能无限重试', async () => {
  const registry = new AgentToolRegistry(); let calls = 0;
  registry.register({ ...definition, async execute() { calls++; return { data: { value: 1 }, evidenceRefs: [], validUntil: '2020-01-01T00:00:00Z' }; } });
  const executor = new ToolExecutor(registry, { maxBatch: 8, maxTotal: 2, maxResultBytes: 1000 }), run = runContext();
  await executor.executeBatch(run, [request]); await executor.executeBatch(run, [{ ...request, requestKey: 'second' }]);
  await expect(executor.executeBatch(run, [{ ...request, requestKey: 'third' }])).rejects.toMatchObject({ code: 'TOOL_BUDGET_EXCEEDED' }); expect(calls).toBe(2);
});
test('已审计的外部工具调用成为受控证据引用并写入恢复绑定', async () => {
  const registry = new AgentToolRegistry(); registry.register({ ...definition, async execute() { return { data: { value: 1 }, evidenceRefs: [] }; } });
  const run = runContext(); run.allowedTools.add('test.read/v1');
  const audit = { async toolStarted() { return '10000000-0000-7000-8000-000000000088'; }, async toolFinished() {} };
  const [result] = await new ToolExecutor(registry, undefined, audit).executeBatch(run, [request]);
  expect(result?.evidenceRefs).toEqual([result?.toolCallRef]);
  expect(run.evidenceRefs.get(result!.toolCallRef)).toBe('10000000-0000-7000-8000-000000000088');
  expect(run.progress.toolEvidenceBindings).toEqual({ [result!.toolCallRef]: '10000000-0000-7000-8000-000000000088' });
});

test('普通工具即使自报绑定能力也不能登记目标或证据',async()=>{
 const registry=new AgentToolRegistry();registry.register({...definition,referenceBindingScope:'household_health_records',async execute(){return {data:{value:1},evidenceRefs:[],referenceBindings:{householdId:runContext().householdId,targets:{['tool-health-object-'+'a'.repeat(24)]:'forged-event'},evidence:{}}};}});
 const run=runContext();const [result]=await new ToolExecutor(registry).executeBatch(run,[request]);
 expect(result?.status).toBe('failed');expect(run.targetRefs.size).toBe(0);expect(run.progress.objectBindings).toBeUndefined();
});

test.each(['foreign-household','invalid-ref','collision','hidden-binding','invalid-output'] as const)('健康查询绑定验证失败不能留下半成品：%s',async mode=>{
 const registry=new AgentToolRegistry(),run=runContext(),targetRef='tool-health-object-'+'a'.repeat(24);
 if(mode==='collision')run.targetRefs.set(targetRef,'existing-event');
 const initial=new Map(run.targetRefs);
 registry.register({...definition,name:'health_context.search',referenceBindingScope:'household_health_records',outputSchema:Type.Object({records:Type.Array(Type.Object({targetRef:Type.String(),evidenceRefs:Type.Array(Type.String())},{additionalProperties:false}))},{additionalProperties:false}),async execute(){return {
  data:mode==='invalid-output'?{records:'invalid'}:{records:mode==='hidden-binding'?[]:[{targetRef,evidenceRefs:[]}]},
  evidenceRefs:[],referenceBindings:{householdId:mode==='foreign-household'?'other-home':run.householdId,targets:{[mode==='invalid-ref'?'unsafe-ref':targetRef]:'event-1'},evidence:{}}
 };}});
 run.allowedTools.add('health_context.search/v1');
 const [result]=await new ToolExecutor(registry).executeBatch(run,[{...request,tool:'health_context.search'}]);
 expect(result?.status).toBe('failed');expect(run.targetRefs).toEqual(initial);expect(run.progress.objectBindings).toBeUndefined();expect(run.progress.toolEvidenceBindings).toBeUndefined();
});
