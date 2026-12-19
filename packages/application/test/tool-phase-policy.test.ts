import { expect, test } from 'vitest';
import { defaultHarnessProfile } from '../src/agent/harness-profile';
import { Type } from '@sinclair/typebox';
import { AgentRunCoordinator } from '../src/agent/run-coordinator';
import { AgentToolRegistry } from '../src/tools/registry';
import { FakeAgentStore } from './support/agent-store';
import { IDS } from './support/fake-unit-of-work';

async function policy() {
  const path = '../src/agent/tool-phase-policy';
  const module = await import(path).catch(() => undefined) as typeof import('../src/agent/tool-phase-policy') | undefined;
  expect(module, 'server tool phase policy must exist').toBeDefined(); return module!;
}
test('decision tools are only the configured registered intersection; final response has none', async () => {
  const { allowedToolsForPhase } = await policy(), profile = defaultHarnessProfile();
  profile.tools.decision = ['nutrition.search', 'unknown.tool'];
  const tools = [{ name: 'nutrition.search', version: 1 }, { name: 'weather.get', version: 1 }];
  expect(allowedToolsForPhase(profile, 'decision', tools)).toEqual([{ name: 'nutrition.search', version: 1 }]);
  expect(allowedToolsForPhase(profile, 'finalResponse', tools)).toEqual([]);
});
test('server rejects wrong phase, unknown versions and total request budget before tool execution', async () => {
  const { assertToolRequestsAllowed } = await policy(), profile = defaultHarnessProfile(); profile.tools.decision = ['nutrition.search']; profile.tools.maxCalls = 1;
  const requests = [{ tool: 'nutrition.search', toolVersion: 1 }], registered = [{ name: 'nutrition.search', version: 1 }];
  expect(() => assertToolRequestsAllowed(profile, 'decision', registered, requests, 0)).not.toThrow();
  expect(() => assertToolRequestsAllowed(profile, 'finalResponse', registered, requests, 0)).toThrow();
  expect(() => assertToolRequestsAllowed(profile, 'decision', registered, requests, 1)).toThrow();
  expect(() => assertToolRequestsAllowed(profile, 'decision', registered, [{ tool: 'nutrition.search', toolVersion: 2 }], 0)).toThrow();
});

test.each(['not_allowed', 'over_budget'] as const)('coordinator prevents %s tools from executing any side effect', async reason => {
  const profile = defaultHarnessProfile(), tools = new AgentToolRegistry(), store = new FakeAgentStore(); let calls = 0;
  tools.register({ name: 'nutrition.search', version: 1, sideEffect: 'read_only', inputSchema: Type.Object({}), outputSchema: Type.Object({}), async execute() { calls++; return { data: {}, evidenceRefs: [] }; } });
  profile.tools.decision = reason === 'not_allowed' ? [] : ['nutrition.search']; profile.tools.maxCalls = 1;
  const agent = new AgentRunCoordinator({ store, tools, harnessProfile: profile, model: { async invoke() { return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'tool_requests', requests: Array.from({ length: reason === 'over_budget' ? 2 : 1 }, (_, index) => ({ requestKey: `search-${index}`, tool: 'nutrition.search', toolVersion: 1, arguments: {}, reasonCode: 'nutrition' })) }; } } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'failed_terminal' });
  expect(calls).toBe(0);
});

test('a repeated lookup after the last allowed call can only compose a read-only answer',async()=>{
 const profile=defaultHarnessProfile(),tools=new AgentToolRegistry(),store=new FakeAgentStore();
 let calls=0, finals=0;
 tools.register({name:'health_context.search',version:1,sideEffect:'read_only',inputSchema:Type.Object({}),outputSchema:Type.Object({}),async execute(){calls++;return {data:{},evidenceRefs:[]};}});
 profile.tools.decision=['health_context.search'];
 profile.tools.maxCalls=1;
 const agent=new AgentRunCoordinator({store,tools,harnessProfile:profile,preserveModelReply:true,model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step')return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'tool_requests',requests:[{requestKey:'lookup',tool:'health_context.search',toolVersion:1,arguments:{},reasonCode:'missing_context'}]};
  finals++;
  expect(request.availableTools).toEqual([]);
  expect(request.availableActions).toEqual([]);
  return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'没有找到这条训练，暂时没改。',evidenceRefs:[],receiptRefs:[]}};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 expect({calls,finals}).toEqual({calls:1,finals:1});
});
