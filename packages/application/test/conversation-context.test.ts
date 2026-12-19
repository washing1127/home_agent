import {expect,test} from 'vitest';
import {AgentRunCoordinator} from '../src/agent/run-coordinator';
import {defaultHarnessProfile} from '../src/agent/harness-profile';
import type {ConversationSummarizer,ConversationSummaryInput} from '../src/agent/conversation-summary';
import type {ModelTurnRequest,InputSnapshot} from '../src/agent/types';
import {FakeAgentStore} from './support/agent-store';
import {IDS} from './support/fake-unit-of-work';
const final={protocol:'home-health-agent/model-turn/v1' as const,kind:'final_response' as const,schemaVersion:1 as const,message:{text:'原始回复',evidenceRefs:[],receiptRefs:[]}};
function setup(){const store=new FakeAgentStore();store.inputs=async():Promise<InputSnapshot>=>({members:[{id:IDS.actor,label:'虚构成员'}],confirmations:[],messages:[{id:'old-user',sourceId:'s1',role:'user',text:'我说的是哑铃重量。'.repeat(80),createdAt:'2026-12-01T16:01:00Z'},{id:'old-assistant',sourceId:'s2',role:'assistant',text:'了解。'},{id:'recent-user',sourceId:'s3',role:'user',text:'继续训练'},{id:'recent-assistant',sourceId:'s4',role:'assistant',text:'好的'},{id:IDS.message,sourceId:IDS.source,role:'user',text:'加到20公斤'}]});const profile=defaultHarnessProfile();profile.context.sections.find(s=>s.name==='recentMessages')!.maxTokens=400;return{store,profile};}
test('omitted old dialogue is summarized once and supplied to the main model',async()=>{const {store,profile}=setup();const inputs:ConversationSummaryInput[]=[];let captured:ModelTurnRequest|undefined;const summarizer:ConversationSummarizer={async summarize(input){inputs.push(input);return{status:'generated',summary:{version:1,fingerprint:'a'.repeat(64),text:'讨论哑铃重量',sourceMessageIds:input.messages.map(m=>m.id),coveredThroughMessageId:input.messages.at(-1)!.id,incomplete:false}};}};const coordinator=new AgentRunCoordinator({store,harnessProfile:profile,conversationSummarizer:summarizer,model:{async invoke(_run,request){captured=request;return final;}}});expect(await coordinator.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});expect(inputs).toHaveLength(1);expect(inputs[0]!.messages.map(m=>m.id)).toEqual(['old-user','old-assistant']);expect(captured?.conversationSummary?.text).toBe('讨论哑铃重量');expect(store.snapshot.progress.conversationSummary?.coveredThroughMessageId).toBe('old-assistant');expect(store.responses[0]!.message.text).toBe('原始回复');});
test('summary failure does not fail the reply and explicitly marks missing history',async()=>{const {store,profile}=setup();let captured:ModelTurnRequest|undefined;const coordinator=new AgentRunCoordinator({store,harnessProfile:profile,conversationSummarizer:{async summarize(){return{status:'unavailable',reason:'provider_failed'};}},model:{async invoke(_run,request){captured=request;return final;}}});expect(await coordinator.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});expect(captured?.conversationCoverage).toMatchObject({summaryStatus:'unavailable',incomplete:true});expect(store.snapshot.progress.conversationSummary).toBeUndefined();});
test('retry reuses persisted summary and input rather than summarizing again',async()=>{const {store,profile}=setup();let summaries=0,calls=0;const summarizer:ConversationSummarizer={async summarize(input){summaries++;return{status:'generated',summary:{version:1,fingerprint:'a'.repeat(64),text:'虚构摘要',sourceMessageIds:input.messages.map(m=>m.id),coveredThroughMessageId:input.messages.at(-1)!.id,incomplete:false}};}};const model={async invoke(){calls++;if(calls===1)throw new Error('fake transient');return final;}};const coordinator=new AgentRunCoordinator({store,harnessProfile:profile,conversationSummarizer:summarizer,model});expect(await coordinator.execute(IDS.household,IDS.run)).toMatchObject({status:'failed_retryable'});expect(await coordinator.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});expect(summaries).toBe(1);});
test('successful query survives a main-model retry without spending the tool budget again',async()=>{
 const {AgentToolRegistry}=await import('../src/tools/registry');const {Type}=await import('@sinclair/typebox');
 const store=new FakeAgentStore(),profile=defaultHarnessProfile(),tools=new AgentToolRegistry();let queries=0,calls=0,captured:ModelTurnRequest|undefined;
 tools.register({name:'health_context.search',version:1,sideEffect:'read_only',inputSchema:Type.Object({}),outputSchema:Type.Object({text:Type.String()}),async execute(){queries++;return{data:{text:'虚构查询结果'},evidenceRefs:[]};}});
 profile.tools.decision=['health_context.search'];profile.tools.maxCalls=1;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:profile,tools,model:{async invoke(_run,request){calls++;if(calls===1)return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'tool_requests',requests:[{requestKey:'lookup',tool:'health_context.search',toolVersion:1,arguments:{},reasonCode:'missing_context'}]};if(calls===2)throw new Error('fake transient');captured=request;return final;}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toMatchObject({status:'failed_retryable'});
 expect(await coordinator.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 expect(captured).toMatchObject({remainingToolCalls:0,availableTools:[]});
 expect(captured?.toolResults).toEqual([expect.objectContaining({status:'succeeded',data:{text:'虚构查询结果'}})]);expect(queries).toBe(1);
});
test('summary that cannot fit configured JSON section never advances the checkpoint',async()=>{
 const {store,profile}=setup();profile.context.sections.find(s=>s.name==='conversationSummary')!.maxTokens=100;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:profile,conversationSummarizer:{async summarize(input){return{status:'generated',summary:{version:1,fingerprint:'a'.repeat(64),text:'"'.repeat(200),sourceMessageIds:input.messages.map(m=>m.id),coveredThroughMessageId:input.messages.at(-1)!.id,incomplete:false}};}},model:{async invoke(){return final;}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});expect(store.snapshot.progress.conversationSummary).toBeUndefined();expect(store.snapshot.progress.conversationSummaryStatus).toBe('unavailable');
});

test('omitted photo evidence is summarized inside its parent, never used as a message anchor',async()=>{
 const {store,profile}=setup(),input=await store.inputs();
 input.messages.splice(1,0,{id:'photo-derivative',sourceId:'photo-source',parentMessageId:'old-user',createdAt:input.messages[0]!.createdAt!,role:'user',text:'虚构图片识别：米饭一碗'});
 store.inputs=async()=>input;
 let captured:ConversationSummaryInput|undefined;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:profile,conversationSummarizer:{async summarize(value){captured=value;return{status:'generated',summary:{version:1,fingerprint:'a'.repeat(64),text:'虚构摘要',sourceMessageIds:value.messages.map(m=>m.id),coveredThroughMessageId:value.messages.at(-1)!.id,incomplete:false}};}},model:{async invoke(){return final;}}});
 await coordinator.execute(IDS.household,IDS.run);
 expect(captured?.messages.map(message=>message.id)).toEqual(['old-user','old-assistant']);
 expect(JSON.parse(captured!.messages[0]!.text)).toMatchObject({attachmentEvidence:[{evidenceRef:'evidence-2',text:'虚构图片识别：米饭一碗',createdAt:'2026-12-01T16:01:00Z'}]});
 expect(store.snapshot.progress.conversationSummary?.coveredThroughMessageId).toBe('old-assistant');
});
