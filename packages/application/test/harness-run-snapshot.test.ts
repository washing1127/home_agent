import { expect, test } from 'vitest';
import { AgentRunCoordinator } from '../src/agent/run-coordinator';
import { defaultHarnessProfile } from '../src/agent/harness-profile';
import { SafeError } from '../../contracts/src/errors';
import { FakeAgentStore } from './support/agent-store';
import { IDS } from './support/fake-unit-of-work';
import type { ModelEngine } from '../src/agent/types';

test('retry freezes the original profile even after worker config changes', async () => {
  const store = new FakeAgentStore(), first = defaultHarnessProfile(); first.profileVersion = 'original-1';
  let calls = 0; const versions: (string | undefined)[] = [];
  const model: ModelEngine = { async invoke(run) {
    calls++; versions.push(run.progress.harness?.profileVersion);
    if (calls === 1) throw new SafeError({ code: 'FAKE_NETWORK', category: 'provider', retryable: true, userMessage: '虚构失败' });
    return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '虚构查询回复', evidenceRefs: [], receiptRefs: [] } };
  } };
  expect(await new AgentRunCoordinator({ store, model, harnessProfile: first }).execute(IDS.household, IDS.run)).toMatchObject({ status: 'failed_retryable' });
  const frozenHash = store.snapshot.progress.harness?.sha256;
  expect(frozenHash).toMatch(/^[a-f0-9]{64}$/);
  const second = defaultHarnessProfile(); second.profileVersion = 'changed-2'; second.prompts.decision = '已变更指令';
  expect(await new AgentRunCoordinator({ store, model, harnessProfile: second }).execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(versions).toEqual(['original-1', 'original-1']); expect(store.snapshot.progress.harness?.sha256).toBe(frozenHash);
});

test('model turn budget is retained across retry attempts', async () => {
  const store = new FakeAgentStore(), profile = defaultHarnessProfile(); profile.limits.maxTurns = 2;
  let calls = 0;
  const model: ModelEngine = { async invoke() { calls++; throw new SafeError({ code: 'FAKE_NETWORK', category: 'provider', retryable: true, userMessage: '虚构失败' }); } };
  for (let attempt = 0; attempt < 3; attempt++) await new AgentRunCoordinator({ store, model, harnessProfile: profile }).execute(IDS.household, IDS.run);
  expect(calls).toBe(2); expect(store.snapshot.status).toBe('failed_terminal');
});

test('a configured sixteen-turn budget is honored rather than silently capped at twelve', async () => {
  const store=new FakeAgentStore(),profile=defaultHarnessProfile();profile.limits.maxTurns=16;let calls=0;
  const model:ModelEngine={async invoke(){calls++;throw new SafeError({code:'FAKE_NETWORK',category:'provider',retryable:true,userMessage:'虚构失败'});}};
  for(let attempt=0;attempt<17;attempt++)await new AgentRunCoordinator({store,model,harnessProfile:profile}).execute(IDS.household,IDS.run);
  expect(calls).toBe(16);
});

test('optional context trimming does not append a generic warning to an answer', async () => {
  const store=new FakeAgentStore(),profile=defaultHarnessProfile();
  const model:ModelEngine={async invoke(run){run.harnessCoverage=[{name:'retrievedContext',originalCount:2,retainedCount:1,estimatedTokens:200,reason:'section_budget'}];return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构查询回复。',evidenceRefs:[],receiptRefs:[]}};}};
  await new AgentRunCoordinator({store,model,harnessProfile:profile}).execute(IDS.household,IDS.run);
  expect(store.responses[0]?.message.text).toBe('虚构查询回复。');
});

test('a completed read-only query preserves its answer without write-status boilerplate', async () => {
  const store=new FakeAgentStore(),profile=defaultHarnessProfile();
  await new AgentRunCoordinator({store,harnessProfile:profile,model:{async invoke(){return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'查询完成，虚构天气为23度。',evidenceRefs:[],receiptRefs:[]}};}}}).execute(IDS.household,IDS.run);
  expect(store.responses[0]?.message.text).toBe('查询完成，虚构天气为23度。');
});

test.each([
  '我是家庭健康助理，可以帮你记录饮食、查询历史。了解你的问题后，我会给出建议。',
  '你中午吃了一碗面。根据这条饮食记录，只能粗略估算热量；份量和用油会影响结果。',
  '根据你之前记录的午餐，估计约 500–800 千卡。你已经说明是一碗，但尚缺少重量。',
  '之前已记录的睡眠是七小时；这次查询不会新增记录。',
  '我没有保存新的健康记录；这一餐的热量仍需结合份量估算。',
  '确认份量后可以提高估算准确度。你已经提供了食物名称。',
  'I can help you record meals. You have already described the portion.',
  '已回顾最近的饮食记录，本轮不新增记录。\n- 午餐：已记录“一碗面”。\n- 早餐：已记录“一碗粥”。',
  '我是家庭健康助理。你已经记录了午餐，我可以继续帮你查询和解释。',
  '我之前已经为你记录了午餐，现在只作回顾。',
])('read-only explanations preserve their full answer: %s', async text => {
  const store = new FakeAgentStore();
  await new AgentRunCoordinator({ store, harnessProfile: defaultHarnessProfile(), model: { async invoke() {
    return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text, evidenceRefs: [], receiptRefs: [] } };
  } } }).execute(IDS.household, IDS.run);
  expect(store.responses[0]?.message.text).toBe(text);
  expect(store.db.rows('health_events')).toHaveLength(0);
});

test('an unsupported operation statement cannot erase unrelated explanatory sentences', async () => {
  const store = new FakeAgentStore();
  await new AgentRunCoordinator({ store, harnessProfile: defaultHarnessProfile(), model: { async invoke() {
    return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '我是家庭健康助理。已保存这次午餐。热量只能根据份量粗略估算。', evidenceRefs: [], receiptRefs: [] } };
  } } }).execute(IDS.household, IDS.run);
  expect(store.responses[0]?.message.text).toContain('我是家庭健康助理。');
  expect(store.responses[0]?.message.text).toContain('热量只能根据份量粗略估算。');
  expect(store.responses[0]?.message.text).not.toContain('已保存这次午餐');
  expect(store.responses[0]?.message.text).toContain('本轮没有保存或修改健康记录。');
});

test.each([
  '我已记录这次午餐。', '已经为你保存了新的体重。', '我帮你记下了。',
  '记录已保存。', '体重修改成功。', 'I have saved your meal.',
])('unreceipted completed write claims remain blocked: %s', async text => {
  const store = new FakeAgentStore();
  await new AgentRunCoordinator({ store, harnessProfile: defaultHarnessProfile(), model: { async invoke() {
    return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text, evidenceRefs: [], receiptRefs: [] } };
  } } }).execute(IDS.household, IDS.run);
  expect(store.responses[0]?.message.text).toBe('本轮没有保存或修改健康记录。');
  expect(store.db.rows('health_events')).toHaveLength(0);
});

test('an evidence-specific limitation remains visible without a generic suffix', async () => {
  const store=new FakeAgentStore();
  const text='目前提供的记录缺少午餐份量，因此只能给出较宽的热量估算范围；补充大致重量后可以缩小范围。';
  await new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),model:{async invoke(run){
    run.harnessCoverage=[{name:'recentMessages',originalCount:3,retainedCount:1,estimatedTokens:200,reason:'section_budget'}];
    return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text,evidenceRefs:[],receiptRefs:[]}};
  }}}).execute(IDS.household,IDS.run);
  expect(store.responses[0]?.message.text).toBe(text);
});
