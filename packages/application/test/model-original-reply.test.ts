import {SafeError} from '../../contracts/src/errors';
import {expect,test} from 'vitest';
import {AgentRunCoordinator} from '../src/agent/run-coordinator';
import {defaultHarnessProfile} from '../src/agent/harness-profile';
import {FakeAgentStore} from './support/agent-store';
import {IDS} from './support/fake-unit-of-work';
import {proposal} from './support/agent';

test.each([false,true])('preserve exact model prose after recording with nutrition=%s',async(nutrition)=>{
 const store=new FakeAgentStore();
 if(nutrition)Object.assign(store,{dailyDietContext:async()=>({currentEntriesComplete:true,coverageNotes:[],groups:[{memberRef:'member-2',date:'2026-12-02',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'diet-new',isCurrent:true,details:{food:'虚构鸡蛋'},intakeStatus:'reported'}]}]})});
 const original='已记下这顿饭。\n\n鸡蛋200克，可以分一些到下一餐。';
 const agent=new AgentRunCoordinator({store,preserveModelReply:true,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){
 if(request.purpose==='decide_next_step')return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[{...proposal(),payload:{...proposal().payload,eventKind:'diet',relatedMemberRefs:[request.members[1]!.memberRef]},sourceRefs:[request.messages[0]!.evidenceRef]}]};
 return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:original,evidenceRefs:[],receiptRefs:request.priorReceipts.map(r=>r.receiptRef)}};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 expect(store.responses[0]?.message.text).toBe(original);expect(store.db.rows('health_events')).toHaveLength(1);
});

test.each(['receipt','blank','json','schema'])('a bad %s draft retries only composition and never publishes the invalid draft',async fault=>{
 const store=new FakeAgentStore();
 let drafts=0;
 const agent=new AgentRunCoordinator({store,preserveModelReply:true,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step')return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[{...proposal(),payload:{...proposal().payload,relatedMemberRefs:[request.members[1]!.memberRef]},sourceRefs:[request.messages[0]!.evidenceRef]}]};
  drafts++;
  if (fault !== 'receipt' && drafts === 1) throw new SafeError({
    code:fault === 'blank'?'provider_blank_response':'provider_invalid_'+fault,
    category:'provider',retryable:true,userMessage:'无效回复'});
  expect(request.formatRetry).toBe(fault === 'receipt'?undefined:fault);
  return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:drafts===1?'无效草稿':'已记好。',evidenceRefs:[],receiptRefs:drafts===1?['receipt-typo']:request.priorReceipts.map(r=>r.receiptRef)}};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 expect(store.responses.map(r=>r.message.text)).toEqual(['已记好。']);
 expect(store.db.rows('health_events')).toHaveLength(1);
 expect(drafts).toBe(2);
});

test.each([0,1])('rechecks multi-day weigh-in before executing %i incomplete measurements',async firstCount=>{
 const store=new FakeAgentStore(), input=await store.inputs();
 input.messages[0]!.text='昨天称重60.1，今天60.2';
 store.inputs=async()=>input;
 const services=store.services.bind(store);
 store.services=run=>({...services(run),directRecording:true});
 let decisions=0;
 const agent=new AgentRunCoordinator({store,preserveModelReply:true,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step'){
   decisions++;
   const count=decisions===1?firstCount:2;
   if(count)return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:['昨天','今天'].slice(0,count).map((day,i)=>({
    ...proposal(),proposalKey:'m'+i,payload:{...proposal().payload,eventKind:'measurement' as const,statementKind:'self_report' as const,relatedMemberRefs:[request.members[0]!.memberRef],occurredAt:{precision:'day' as const,localDate:'2026-12-0'+(i+1),timezone:'Asia/Shanghai',originalExpression:day},details:{weight:i?60.2:60.1}},sourceRefs:[request.messages[0]!.evidenceRef]}))};
  }
  return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'两天都记好了。',evidenceRefs:[],receiptRefs:request.priorReceipts.map(r=>r.receiptRef)}};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 expect(decisions).toBe(2);
 expect(store.db.rows('health_events')).toHaveLength(2);
});

test.each([
 ['早餐再加一杯牛奶',2],
 ['早餐再加一杯牛奶？',1],
 ['假设体重61公斤',1],
 ['划船 16*8 16*7，练完要洗脸吗？',2],
 ['计划划船 16*8 16*7，合适吗？',1],
 ['今天称重61.2',2],
 ['不要记，今天称重60',1],
] as const)('recheck can still end without a write for %s',async(text,expected)=>{
 const store=new FakeAgentStore(),input=await store.inputs();
 input.messages[0]!.text=text;
 store.inputs=async()=>input;
 let decisions=0;
 const agent=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),preserveModelReply:true,model:{async invoke(){
  decisions++;
  return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',dietWriteStatus:'not_requested',message:{text:'没有新增。',evidenceRefs:[],receiptRefs:[]}};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 expect(decisions).toBe(expected);
 expect(store.db.rows('health_events')).toHaveLength(0);
});

test('a nutrient heavier than its reported food cannot enter the daily subtotal',async()=>{
 const store=new FakeAgentStore();
 Object.assign(store,{dailyDietContext:async()=>({coverageNotes:[],groups:[{
  memberRef:'member-2',date:'2026-12-02',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],
  items:[{eventRef:'diet-new',isCurrent:true,details:{items:[{name:'虚构饼干',amount:'25g'}]},intakeStatus:'reported'}]
 }]})});
 const totals:(number|null|undefined)[]=[];
 const agent=new AgentRunCoordinator({store,preserveModelReply:true,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){
  const envelope={protocol:'home-health-agent/model-turn/v1',schemaVersion:1} as const;
  if(request.purpose==='decide_next_step')return {...envelope,kind:'action_proposals',proposals:[{...proposal(),payload:{...proposal().payload,eventKind:'diet',relatedMemberRefs:[request.members[1]!.memberRef]},sourceRefs:[request.messages[0]!.evidenceRef]}]};
  const message={text:'已记录，估值暂缺。',evidenceRefs:[],receiptRefs:request.priorReceipts.map(r=>r.receiptRef)};
  if(request.nutritionStage==='estimate')return {...envelope,kind:'final_response',message,nutritionEstimates:[
   {eventRef:'diet-new',energyKcal:160,proteinGrams:35,carbohydrateGrams:4,fatGrams:1,assumptions:'虚构估值'}
  ]};
  totals.push(request.nutritionSummary?.groups[0]?.daily?.nutrients.proteinGrams.value);
  return {...envelope,kind:'final_response',message};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 expect(totals).toEqual([null]);
 expect(store.db.rows('health_events')).toHaveLength(1);
});

test('a worker retry resumes the pending review without requesting a second one',async()=>{
 const store=new FakeAgentStore(),input=await store.inputs();
 input.messages[0]!.text='今天称重61.2';
 store.inputs=async()=>input;
 const reviews:(string|undefined)[]=[];
 const agent=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),preserveModelReply:true,model:{async invoke(_run,request){
  reviews.push(request.recordingReview);
  if(reviews.length===2)throw new SafeError({code:'TEMPORARY_PROVIDER_FAILURE',category:'provider',retryable:true,userMessage:'临时失败'});
  return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'请确认单位。',evidenceRefs:[],receiptRefs:[]}};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toEqual({status:'failed_retryable'});
 expect(await agent.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(reviews).toEqual([undefined,'measurements','measurements']);
 expect(store.db.rows('health_events')).toHaveLength(0);
});
