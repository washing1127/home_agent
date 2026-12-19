import type {ModelProvider} from '../src/providers/types';
import {DeepSeekModelProvider} from '../../infrastructure/src/providers/cloud/index';
import {defaultHarnessProfile,snapshotHarnessProfile} from '../src/agent/harness-profile';
import {ContextAssembler} from '../src/agent/context-assembler';
import {AgentToolRegistry} from '../src/tools/registry';
import {FakeAgentStore} from './support/agent-store';
import { expect, test } from 'vitest';
import { Type } from '@sinclair/typebox';
import { ProviderRegistry, ProviderRouter } from '../src/providers';
import { FakeModelProvider, FakeProgram } from '../../infrastructure/src/providers/fake';
import { runContext } from './support/agent';
import { MODEL_TURN_PROTOCOL } from '../../contracts/src/model-turn';
import type { ModelTurnRequest } from '../src/agent/types';
const response = { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'final_response', message: { text: '虚构回复', evidenceRefs: [], receiptRefs: [] } };
const request: ModelTurnRequest = { protocol: MODEL_TURN_PROTOCOL, purpose: 'decide_next_step', messages: [], members: [], pendingConfirmations: [], availableTools: [], availableActions: [], priorReceipts: [], toolResults: [] };
async function engine(program: FakeProgram, provider: ModelProvider | FakeModelProvider = new FakeModelProvider(program)) {
  const registry = await ProviderRegistry.build({ registrations: [{ providerType: 'model', adapterName: 'fake-model', adapterVersion: '1', capabilitiesSchema: Type.Object({}, { additionalProperties: false }), limitsSchema: Type.Object({}, { additionalProperties: false }), requiredSecretSlots: [], create: () => provider }], instances: [{ instanceName: 'fake', providerType: 'model', adapterName: 'fake-model', enabled: true, serviceOrModel: 'fake-v1', secretRefs: {}, capabilities: {}, limits: {} }], routes: { model: { preferred: 'fake', fallbacks: [], retry: { maxAttemptsPerProvider: 1, baseDelayMs: 1, maxDelayMs: 1 }, circuit: { failureThreshold: 3, cooldownMs: 10, probeLimit: 1 } } }, secrets: { async getRequired() { throw new Error('No secrets'); } } });
  const router = new ProviderRouter({ registry, audit: { async begin(input) { return input.callId; }, async finish() { return true; } } });
  const path = '../src/agent/model-turn-engine'; const runtime = await import(path).catch(() => undefined) as typeof import('../src/agent/model-turn-engine') | undefined;
  expect(runtime, 'ModelTurnEngine must exist').toBeDefined();
  return new runtime!.ModelTurnEngine(router, { async begin() { return 'test-model-call'; }, async finish() {} });
}
test('引擎通过现有Provider路由调用并严格解析三选一输出', async () => {
  const program = new FakeProgram([{ kind: 'success', value: { output: JSON.stringify(response) } }]); const model = await engine(program);
  expect(await model.invoke(runContext(), request, 1)).toEqual(response); expect(program.calls[0]?.operation).toBe('decideNextStep');
});
test('决定阶段不转发文本，最终用途拒绝混合或非final_response输出', async () => {
  const program = new FakeProgram([{ kind: 'success', value: { output: JSON.stringify({ ...response, operatorMemberId: 'forged' }) } }]); const model = await engine(program);
  await expect(model.invoke(runContext(), request, 1)).rejects.toMatchObject({ category: 'protocol' });
});

test('模型调用为每个Provider尝试保存关联审计，包含最终类型', async () => {
  const program = new FakeProgram([{ kind: 'success', value: { output: JSON.stringify(response) } }]);
  const model = await engine(program); const calls: string[] = [];
  model.audit = { async begin(_run, providerCallId, turn) { calls.push(`begin:${turn}:${providerCallId.length}`); return 'model-call'; }, async finish(_run, id, kind) { calls.push(`finish:${id}:${kind}`); } };
  await model.invoke(runContext(), request, 1);
  expect(calls[0]).toBe('begin:1:36'); expect(calls[1]).toBe('finish:model-call:final_response');
});

test('R2 非法proposal在严格验证失败前交给持久审计钩子', async () => {
  const raw = { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: [{ action: 'health_event.record', operatorMemberId: 'forged' }] };
  const model = await engine(new FakeProgram([{ kind: 'success', value: { output: JSON.stringify(raw) } }])); const outputs: unknown[] = [];
  await expect(model.invoke(runContext(), request, 1, undefined, async value => { outputs.push(value); })).rejects.toMatchObject({ category: 'protocol' });
  expect(outputs).toEqual([raw]);
});

async function capture(text:string,phase:ModelTurnRequest['purpose']='decide_next_step',budget=16384){
  const store=new FakeAgentStore(),snapshot=await store.inputs(),run=runContext();
  run.memberRefs.clear();
  const current=snapshot.messages[0]!;
  snapshot.messages=[
    {...current,id:'question',sourceId:'old',text:'食物甲能代替食物乙吗？还要放糖吗？'},
    {...current,id:'answer',sourceId:'reply',role:'assistant',text:'先回答甲和糖。'},
    {...current,text},
  ];
  store.inputs=async()=>snapshot;
  const profile=defaultHarnessProfile();
  profile.context.sections.find(s=>s.name==='recentMessages')!.maxTokens=budget;
  run.progress.harness=snapshotHarnessProfile(profile);
  const input=await new ContextAssembler(store,new AgentToolRegistry()).assemble(run);
  input.purpose=phase;
  let wire='';
  const provider=new DeepSeekModelProvider({instanceName:'fake',model:'deepseek-chat',apiKey:{reveal:()=> 'fictional'},fetch:async(_url,init)=>{
    wire=String(init?.body);
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(response)}}]}));
  }});
  const model=await engine(new FakeProgram([]),provider);
  await model.invoke(run,input,1);
  return JSON.parse(wire) as {messages:{role:string;content:string}[]};
}

test.each(['decide_next_step','compose_final_response'] as const)('HTTP %s preserves original roles, puts current question last and removes duplicate text',async phase=>{
  const text='食物乙有什么好处？\n如果我每天吃乙，还有必要吃甲吗？';
  const {messages}=await capture(text,phase);
  expect(messages.slice(2)).toEqual([
    {role:'user',content:'食物甲能代替食物乙吗？还要放糖吗？'},
    {role:'assistant',content:'先回答甲和糖。'},
    {role:'user',content:text},
  ]);
  expect(messages[0]!.role).toBe('system');
  expect(messages[1]!.role).toBe('user');
  expect(messages[0]!.content).not.toContain('以最后一条用户消息为本轮请求');
  const data=JSON.parse(messages[1]!.content);
  expect(messages[1]!.content).not.toMatch(/先回答甲|食物甲能代替|食物乙有什么/);
  expect(data.outputReferences.evidenceRefs).toEqual(expect.arrayContaining(['evidence-1','evidence-3']));
  expect(data.outputReferences.evidenceRefs).not.toContain('evidence-2');
  expect(data.availableActions.some((a:{payloadSchema?:unknown})=>a.payloadSchema)).toBe(false);
  expect(data.memberScope.requestedTerms).not.toContain('食物乙');
});
test('HTTP keeps full recording schemas for mixed reports without restoring trimmed dialogue',async()=>{
  const {messages}=await capture('早餐吃了50克燕麦，晚上能吃面吗？','decide_next_step',30);
  expect(messages).toHaveLength(3);
  expect(JSON.stringify(messages)).not.toContain('先回答甲');
  expect(JSON.parse(messages[1]!.content).availableActions).toContainEqual(expect.objectContaining({name:'health_event.record',payloadSchema:expect.any(Object)}));
});

test('HTTP sends a standalone question only once even if scope parsing echoed it',async()=>{
  const text='有必要每天吃坚果吗';
  const {messages}=await capture(text);
  expect(messages.at(-1)).toEqual({role:'user',content:text});
  expect(messages[1]!.content).not.toContain(text);
  expect(messages[0]!.content).toContain('not_requested');
});
