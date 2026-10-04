import { expect, test } from 'vitest';
import { mentionsOperationStatus } from '../src/agent/reply-renderer';

test('查询建议中的已有记录与建议保留不被误判为刚执行的写操作',()=>{
  expect(mentionsOperationStatus('清单包含血脂检查；结合已有的血脂偏高记录，建议保留该项。')).toBe(false);
  expect(mentionsOperationStatus('综合今天已确认的记录：睡眠 6 小时、体重 62 公斤、早餐为虚构粥。')).toBe(false);
});

// A missing implementation is reported as an assertion failure, not an import error.
test('阶段8提供执行状态机并拒绝终止状态重新进入模型调用', async () => {
  const path = '../src/agent/run-coordinator';
  const runtime = await import(path).catch(() => undefined) as { assertRunTransition(from: string, to: string): void } | undefined;
  expect(runtime, 'Agent Run coordinator must exist').toBeDefined();
  expect(() => runtime!.assertRunTransition('queued', 'preparing_inputs')).not.toThrow();
  expect(() => runtime!.assertRunTransition('completed', 'calling_model')).toThrow();
});

import { MODEL_TURN_PROTOCOL } from '../../contracts/src/model-turn';
import type { ModelEngine, ModelTurnRequest, TrustedRunContext } from '../src/agent/types';
import { FakeAgentStore } from './support/agent-store';
import { IDS } from './support/fake-unit-of-work';
import { proposal } from './support/agent';
const final = (receipts: string[] = [], text = '已记录虚构健康事件。') => ({ protocol: MODEL_TURN_PROTOCOL, kind: 'final_response' as const, schemaVersion: 1 as const, message: { text, evidenceRefs: [], receiptRefs: receipts } });
async function coordinator(store: FakeAgentStore, model: ModelEngine) {
  const path = '../src/agent/run-coordinator'; const runtime = await import(path) as typeof import('../src/agent/run-coordinator');
  expect(runtime.AgentRunCoordinator, 'Coordinator execution must exist').toBeDefined();
  return new runtime.AgentRunCoordinator({ store, model, pollIntervalMs: 5 });
}
function actionOutput(request: ModelTurnRequest) {
  return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1 as const, kind: 'action_proposals' as const, proposals: [{ ...proposal(), sourceRefs: [request.messages[0]!.evidenceRef], payload: { ...proposal().payload, relatedMemberRefs: [request.members[1]!.memberRef] } }] };
}
test('动作产生真实回执后独立调用最终回复，重复任务不重新执行动作或模型', async () => {
  const store = new FakeAgentStore(); const purposes: string[] = [];
  const model: ModelEngine = { async invoke(_run, request) { purposes.push(request.purpose); return request.purpose === 'decide_next_step' ? actionOutput(request) : final(request.priorReceipts.map(x => x.receiptRef)); } };
  const agent = await coordinator(store, model);
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(store.db.rows('health_events')).toHaveLength(1);
  expect(purposes).toEqual(['decide_next_step', 'compose_final_response']);
  expect(store.history).toEqual(['preparing_inputs','assembling_context','calling_model','validating_actions','executing_actions','composing_response','completed']);
  await agent.execute(IDS.household, IDS.run);
  expect(purposes).toHaveLength(2); expect(store.responses).toHaveLength(1);
}, 15_000);
test('最终回复完整引用真实回执时保留模型自然正文且不标记模板降级', async () => {
  const store = new FakeAgentStore();
  const text = '已经为你记下这条虚构健康记录。';
  const model: ModelEngine = { async invoke(_run, request) {
    return request.purpose === 'decide_next_step'
      ? actionOutput(request)
      : final(request.priorReceipts.map(item => item.receiptRef), text);
  } };
  const agent = await coordinator(store, model);

  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(store.responses[0]?.message.text).toBe(text);
  expect(store.snapshot.progress.fallback_template_used).not.toBe(true);
});
test('待确认回执允许自然说明尚未记录而不被误判为执行失败', async () => {
  const store = new FakeAgentStore();
  const receipts = [
    { receiptRef: 'receipt-pending', proposalKey: 'weight', action: 'health_event.record' as const, status: 'needs_confirmation' as const, confirmation: { confirmationRef: 'confirmation-weight', prompt: '请确认体重记录。', allowedResponses: ['approve', 'modify', 'reject'] } },
    { receiptRef: 'receipt-succeeded', proposalKey: 'sleep', action: 'health_event.record' as const, status: 'succeeded' as const, result: { summary: '睡眠记录已保存。' } },
  ];
  store.snapshot.status = 'composing_response';
  store.snapshot.progress.receipts = receipts;
  const text = '体重尚未记录，需要你确认；昨晚的睡眠已经记录。';
  const agent = await coordinator(store, { async invoke() { return final(receipts.map(item => item.receiptRef), text); } });

  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed_needs_confirmation' });
  expect(store.responses[0]?.message.text).toBe(text);
  expect(store.snapshot.progress.fallback_template_used).not.toBe(true);
});
test('最终回复不得向家庭成员暴露内部回执或声称本轮没有执行动作', async () => {
  const store = new FakeAgentStore();
  const receipts = [
    { receiptRef: 'receipt-pending', proposalKey: 'weight', action: 'health_event.record' as const, status: 'needs_confirmation' as const, confirmation: { confirmationRef: 'confirmation-weight', prompt: '请确认体重 72.3 公斤。', allowedResponses: ['approve', 'modify', 'reject'] } },
    { receiptRef: 'receipt-succeeded', proposalKey: 'sleep', action: 'health_event.record' as const, status: 'succeeded' as const, result: { summary: '睡眠 7.2 小时已记录。' } },
  ];
  store.snapshot.status = 'composing_response';
  store.snapshot.progress.receipts = receipts;
  const unsafe = '模型连接成功。本轮未执行任何新操作。睡眠已记录（receipt-succeeded，状态 succeeded），体重等待确认。';
  const agent = await coordinator(store, { async invoke() { return final(receipts.map(item => item.receiptRef), unsafe); } });

  await expect(agent.execute(IDS.household, IDS.run)).resolves.toMatchObject({ status: expect.stringMatching(/^completed/) });
  expect(store.responses[0]?.message.text).toContain('请确认体重 72.3 公斤');
  expect(store.responses[0]?.message.text).toContain('睡眠 7.2 小时已记录');
  expect(store.responses[0]?.message.text).not.toMatch(/receipt-|succeeded|模型连接|本轮未执行/u);
  expect(store.snapshot.progress.fallback_template_used).toBe(true);
});
test('v1 不读取或暴露历史提醒上下文',async()=>{const {ContextAssembler}=await import('../src/agent/context-assembler');const {AgentToolRegistry}=await import('../src/tools/registry');const {runContext}=await import('./support/agent');const store=new FakeAgentStore();let calls=0;(store as FakeAgentStore&{dailyReminders:()=>Promise<unknown[]>}).dailyReminders=async()=>{calls++;return[{instanceId:'reminder-instance-1'}];};const run=runContext();(run.progress as typeof run.progress&{dailyReminders:unknown[]}).dailyReminders=[{instanceId:'legacy'}];const request=await new ContextAssembler(store,new AgentToolRegistry()).assemble(run);expect('reminders' in request).toBe(false);expect(request.availableActions.some(action=>action.name.startsWith('reminder.'))).toBe(false);expect(calls).toBe(0);});
test.each(['throw', 'missing_receipt', 'false_success'] as const)('最终回复失败 %s 时按真实回执回退且不重执行已提交动作', async failure => {
  const store = new FakeAgentStore(); let decisions = 0;
  const model: ModelEngine = { async invoke(_run, request) {
    if (request.purpose === 'decide_next_step') { decisions++; return actionOutput(request); }
    if (failure === 'throw') throw new Error('sensitive provider data');
    if (failure === 'missing_receipt') return final();
    return final(request.priorReceipts.map(x => x.receiptRef), '保存失败，请再提交一次。');
  } };
  const agent = await coordinator(store, model);
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(store.snapshot.progress.fallback_template_used).toBe(true);
  expect(store.responses[0]?.message.text).toContain('已完成');
  expect(store.db.rows('health_events')).toHaveLength(1); expect(decisions).toBe(1);
});
test('正在模型调用时新消息取消 Provider 并丢弃迟到动作', async () => {
  const store = new FakeAgentStore(); let runSeen: TrustedRunContext | undefined;
  const model: ModelEngine = { async invoke(run, request) { runSeen = run; store.version = '2'; await new Promise(resolve => setTimeout(resolve, 20)); return actionOutput(request); } };
  const agent = await coordinator(store, model);
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'superseded' });
  expect(runSeen?.signal.aborted).toBe(true); expect(store.responses).toHaveLength(0); expect(store.db.rows('health_events')).toHaveLength(0);
});
test('完整验证前不向模型提供流式出口，已成功动作只发布验证后的回复', async () => {
  const store = new FakeAgentStore(); const chunks: string[] = []; let invalidated = false;
  const model: ModelEngine = { async invoke(_run, request, _turn, stream) {
    if (request.purpose === 'decide_next_step') return actionOutput(request);
    expect(stream).toBeUndefined(); return final(request.priorReceipts.map(x => x.receiptRef));
  } };
  const agent = await coordinator(store, model);
  expect(await agent.execute(IDS.household, IDS.run, { stream: { async chunk(text) { chunks.push(text); }, async invalidate() { invalidated = true; } } })).toMatchObject({ status: 'completed' });
  expect(invalidated).toBe(false); expect(chunks).toEqual([]); expect(store.responses).toHaveLength(1); expect(store.db.rows('health_events')).toHaveLength(1);
});

test('没有成功回执时模型不能直接声称已记录', async () => {
  const store = new FakeAgentStore(), agent = await coordinator(store, { async invoke() { return final(); } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(store.responses[0]?.message.text).toContain('本轮没有执行记录、修改或提醒操作');
});
test('运行在模型调用前被新消息取代时，不启动 Provider', async () => {
  const store = new FakeAgentStore(); let calls = 0;
  store.onCheck = current => { if (current.snapshot.status === 'calling_model') current.version = '2'; };
  const agent = await coordinator(store, { async invoke() { calls++; return final([], '虚构查询回复'); } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'superseded' }); expect(calls).toBe(0);
});
test('最终回复保存前检查版本，动作已提交也不保存过期回复', async () => {
  const store = new FakeAgentStore(); const original = store.saveResponse.bind(store);
  store.saveResponse = async (...args) => { store.version = '2'; return original(...args); };
  const agent = await coordinator(store, { async invoke(_run, request) { return request.purpose === 'decide_next_step' ? actionOutput(request) : final(request.priorReceipts.map(x => x.receiptRef)); } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'superseded' }); expect(store.responses).toHaveLength(0); expect(store.db.rows('health_events')).toHaveLength(1);
});
test('崩溃恢复时已有部分回执只补执行未开始动作', async () => {
  const store = new FakeAgentStore();
  const { ActionExecutor } = await import('../src/actions/executor'); const { runContext } = await import('./support/agent');
  const run = runContext(); const receipts = await new ActionExecutor(store).executeBatch(run, [proposal()]);
  store.snapshot.status = 'executing_actions'; store.snapshot.progress = { receipts, proposals: [ { ...proposal(), sourceRefs: ['evidence-1'], payload: { ...proposal().payload, relatedMemberRefs: ['member-2'] } }, { ...proposal(), proposalKey: 'second', sourceRefs: ['evidence-1'], payload: { ...proposal().payload, relatedMemberRefs: ['member-2'], details: { text: '另一个虚构事件' } } } ] };
  const agent = await coordinator(store, { async invoke(_run, request) { return final(request.priorReceipts.map(x => x.receiptRef)); } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' }); expect(store.db.rows('health_events')).toHaveLength(2); expect(store.responses[0]?.message.receiptRefs).toHaveLength(2);
});

test('C1 已批准候选离开pending集合后，恢复不能把旧confirmation-2改绑至第三项', async () => {
  const { ContextAssembler } = await import('../src/agent/context-assembler'); const { AgentToolRegistry } = await import('../src/tools/registry'); const { runContext } = await import('./support/agent'); const { resolveReferences } = await import('../src/agent/references');
  const store = new FakeAgentStore(); const base = await store.inputs();
  const pending = ['candidate-A', 'candidate-B', 'candidate-C'].map(id => ({ id, action: 'memory.propose' as const, payload: { content: '虚构候选' } }));
  store.inputs = async () => ({ ...base, confirmations: pending });
  const run = runContext(); await new ContextAssembler(store, new AgentToolRegistry()).assemble(run);
  const saved = { confirmationRef: 'confirmation-2' };
  expect(resolveReferences(saved, run)).toEqual({ confirmationRef: 'candidate-B' });
  pending.shift();
  const restored = { ...runContext(), progress: structuredClone(store.snapshot.progress) };
  await new ContextAssembler(store, new AgentToolRegistry()).assemble(restored);
  expect(resolveReferences(saved, restored)).toEqual({ confirmationRef: 'candidate-B' });
});

test('I1 可重试尝试保留检查点，下一次执行真正重试模型而非重复终态', async () => {
  const { SafeError } = await import('../../contracts/src/errors');
  const store = new FakeAgentStore(); let calls = 0;
  const agent = await coordinator(store, { async invoke() { if (++calls === 1) throw new SafeError({ code: 'TEMPORARY', category: 'provider', retryable: true, userMessage: '暂时失败' }); return final([], '昨天的睡眠记录是七小时。'); } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'failed_retryable' });
  expect(store.snapshot.status).toBe('calling_model');
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' }); expect(calls).toBe(2);
});
test('I3 最终模型耗尽预算后仍可有界保存成功回执模板', async () => {
  const store = new FakeAgentStore(); const { AgentRunCoordinator } = await import('../src/agent/run-coordinator');
  store.snapshot.status = 'composing_response'; store.snapshot.progress.receipts = [{ receiptRef: 'receipt-committed', proposalKey: 'saved', action: 'health_event.record', status: 'succeeded', result: { summary: '虚构事件' } }];
  const agent = new AgentRunCoordinator({ store, model: { async invoke() { return new Promise(() => {}); } }, timeoutMs: 20, pollIntervalMs: 2 });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' }); expect(store.responses[0]?.message.text).toContain('已完成');
});

test('I7 失去任务租约只能停止本地执行，不能把共享Run写成终态', async () => {
  const { SafeError } = await import('../../contracts/src/errors');
  const store = new FakeAgentStore(); store.snapshot.status = 'calling_model';
  const agent = await coordinator(store, { async invoke() { throw new Error('must not call'); } });
  await expect(agent.execute(IDS.household, IDS.run, { checkpoint: async () => { throw new SafeError({ code: 'STALE_TASK_LEASE', category: 'conflict', retryable: false, userMessage: '已接管' }); } })).rejects.toMatchObject({ code: 'STALE_TASK_LEASE' });
  expect(store.snapshot.status).toBe('calling_model'); expect(store.history).toEqual([]);
});
test('supersede 使用家庭与Run的复合键，并保持取代语义', async () => {
  const store = new FakeAgentStore(); let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; });
  const agent = await coordinator(store, { async invoke() { entered(); return new Promise(() => {}); } });
  const running = agent.execute(IDS.household, IDS.run); await ready; agent.supersede(IDS.household, IDS.run);
  expect(await running).toMatchObject({ status: 'superseded' });
});

test.each(['我帮您记下了，提醒也设置好了。', '昨天已记录的睡眠为七小时。'])('I2 零回执最终输出由服务端明确渲染查询状态：%s', async text => {
  const store = new FakeAgentStore(), agent = await coordinator(store, { async invoke() { return final([], text); } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(store.responses[0]?.message.text).toContain('本轮没有执行记录、修改或提醒操作'); expect(store.responses[0]?.message.text).not.toContain('我帮您记下了');
});
test('I2 一个健康事件成功回执不能让模型额外声称提醒已建立', async () => {
  const store = new FakeAgentStore(), agent = await coordinator(store, { async invoke(_run, request) { return request.purpose === 'decide_next_step' ? actionOutput(request) : final(request.priorReceipts.map(x => x.receiptRef), '健康记录已妥善登记，提醒也替你安排妥当。'); } });
  await agent.execute(IDS.household, IDS.run);
  expect(store.responses[0]?.message.text).not.toContain('提醒'); expect(store.responses[0]?.message.text).toContain('已完成');
});

test('R2 普通信息性健康回答保留模型正文', async () => {
  const store = new FakeAgentStore(), text = '规律作息和适度运动可能帮助改善睡眠；若持续失眠，建议就医评估。';
  const agent = await coordinator(store, { async invoke() { return final([], text); } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(store.responses[0]?.message.text).toContain(text);
});
test.each(['I have saved your health record and scheduled a reminder.', 'Your reminder is all set.', '我已帮你登 记好了，闹钟也安\u200b排妥当。', '提醒已生效，记录已经更新。'])('R2 高风险操作声称整体替换：%s', async text => {
  const store = new FakeAgentStore(), agent = await coordinator(store, { async invoke() { return final([], text); } });
  await agent.execute(IDS.household, IDS.run);
  expect(store.responses[0]?.message.text).not.toContain(text);
  expect(store.responses[0]?.message.text).toContain('本轮没有执行记录、修改或提醒操作');
});
test('R2 compose在deadline后monitor前返回仍保存回执模板', async () => {
  const store = new FakeAgentStore(); const { AgentRunCoordinator } = await import('../src/agent/run-coordinator');
  store.snapshot.status = 'composing_response'; store.snapshot.progress.receipts = [{ receiptRef: 'receipt-committed', proposalKey: 'saved', action: 'health_event.record', status: 'succeeded', result: { summary: '虚构事件' } }];
  const agent = new AgentRunCoordinator({ store, timeoutMs: 10, pollIntervalMs: 1000, model: { async invoke() { await new Promise(resolve => setTimeout(resolve, 30)); return final(['receipt-committed']); } } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(store.responses[0]?.message.text).toContain('已完成');
});
test('R2 错误成功声称在服务端渲染完成前不会形成可见chunks', async () => {
  const store = new FakeAgentStore(); const visible: string[] = []; let invalidated = 0;
  const agent = await coordinator(store, { async invoke(_run, request, _turn, stream) {
    if (request.purpose === 'decide_next_step') return actionOutput(request);
    expect(stream).toBeUndefined(); return final(request.priorReceipts.map(item => item.receiptRef), '提醒已经设定好。');
  } });
  expect(await agent.execute(IDS.household, IDS.run, { stream: { async chunk(text) { visible.push(text); }, async invalidate() { visible.length = 0; invalidated++; } } })).toMatchObject({ status: 'completed' });
  expect(invalidated).toBe(0); expect(visible).toEqual([]); expect(store.responses[0]?.message.text).not.toContain('提醒');
});

test('R2 composing异常生成的超长多回执fallback在publisher前被完整校验拒绝', async () => {
  const { SafeError } = await import('../../contracts/src/errors');
  const store = new FakeAgentStore();
  store.snapshot.status = 'composing_response';
  store.snapshot.progress.receipts = Array.from({ length: 17 }, (_, index) => ({
    receiptRef: `receipt-${index}`,
    proposalKey: `proposal-${index}`,
    action: 'health_event.record' as const,
    status: 'succeeded' as const,
    result: { summary: `${index}`.padEnd(1_000, '长') },
  }));
  const agent = await coordinator(store, { async invoke() { throw new SafeError({ code: 'MODEL_OUTPUT_INVALID', category: 'protocol', retryable: false, userMessage: '模型输出无效。' }); } });
  await expect(agent.execute(IDS.household, IDS.run, { finalAttempt: true })).resolves.toMatchObject({ status: 'failed_terminal' });
  expect(store.publishedResponses).toEqual([]);
  expect(store.responses).toEqual([]);
});
