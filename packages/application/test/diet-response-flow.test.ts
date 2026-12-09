import { expect, test } from 'vitest';
import { AgentRunCoordinator } from '../src/agent/run-coordinator';
import {defaultHarnessProfile} from '../src/agent/harness-profile';
import { FakeAgentStore } from './support/agent-store';
import { IDS } from './support/fake-unit-of-work';
import { proposal } from './support/agent';
import { MODEL_TURN_PROTOCOL } from '../../contracts/src/model-turn';
import type { ModelTurnRequest } from '../src/agent/types';
import type { DailyDietContext } from '../src/health-insights/daily-diet-context';
const nutrition:DailyDietContext={currentEntriesComplete:true,coverageNotes:[],groups:[{memberRef:'member-1',date:'2026-12-08',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'meal-current',isCurrent:true,intakeStatus:'reported',details:{items:[{name:'虚构面包',amount:100,unit:'克'}]}},{eventRef:'meal-earlier',isCurrent:false,intakeStatus:'reported',details:{items:[{name:'虚构早餐',amount:1,unit:'份'}]}}]}]};
const estimate=(eventRef:string,energyKcal:number)=>({eventRef,energyKcal,proteinGrams:10,fatGrams:5,carbohydrateGrams:20,assumptions:'虚构验收估算'});
const final=(request:ModelTurnRequest,text:string,estimates?:ReturnType<typeof estimate>[])=>({protocol:MODEL_TURN_PROTOCOL,schemaVersion:1 as const,kind:'final_response' as const,message:{text,evidenceRefs:[],receiptRefs:request.priorReceipts.map(x=>x.receiptRef)},...(estimates?{nutritionEstimates:estimates}:{})});
function setup(){return Object.assign(new FakeAgentStore(),{async dailyDietContext(){return structuredClone(nutrition);}});}
function action(request:ModelTurnRequest){return {protocol:MODEL_TURN_PROTOCOL,schemaVersion:1 as const,kind:'action_proposals' as const,proposals:[{...proposal(),sourceRefs:[request.messages[0]!.evidenceRef],payload:{...proposal().payload,relatedMemberRefs:[request.members[0]!.memberRef],eventKind:'diet' as const,eventState:'occurred' as const,details:{items:[{name:'虚构面包',amount:100,unit:'克'}]}}}]};}

test('diet response receives program totals before publication, while raw model wording is preserved',async()=>{
 const store=setup(),requests:ModelTurnRequest[]=[];
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,nutrition:async()=>[estimate('meal-current',250),estimate('meal-earlier',400)],model:{async invoke(_run,request){requests.push(structuredClone(request));if(request.purpose==='decide_next_step')return action(request);expect(request.nutritionSummary?.groups[0]?.daily?.nutrients.energyKcal.value).toBe(650);return final(request,'本次约250千卡，今天已记录合计约650千卡。');}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(requests).toHaveLength(2);expect(store.publishedResponses[0]?.message.text).toBe('本次约250千卡，今天已记录合计约650千卡。');
 await coordinator.execute(IDS.household,IDS.run);expect(requests).toHaveLength(2);expect(store.db.rows('health_events')).toHaveLength(1);
});

test('missing food estimate gets one bounded draft step then deterministic totals, not a published draft',async()=>{
 const store=setup(),stages:(string|undefined)[]=[];
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,nutrition:async()=>[estimate('meal-current',250)],model:{async invoke(_run,request){if(request.purpose==='decide_next_step')return action(request);stages.push(request.nutritionStage);if(request.nutritionStage==='estimate')return final(request,'此草稿不展示',[estimate('meal-earlier',400)]);expect(request.nutritionSummary?.groups[0]?.daily?.nutrients.energyKcal.value).toBe(650);return final(request,'按估算约650千卡。');}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(stages).toEqual(['estimate','final']);
 expect(store.publishedResponses.map(x=>x.message.text)).toEqual(['按估算约650千卡。']);expect(store.db.rows('health_events')).toHaveLength(1);
});

test('read-only diet query receives daily totals without writing or calling them newly recorded',async()=>{
 const {AgentToolRegistry}=await import('../src/tools/registry');
 const {createHealthContextTool}=await import('../src/tools/health-context');
 const store=setup(),registry=new AgentToolRegistry();
 const retrieval={async retrieve(){return{items:[{candidate:{id:IDS.message,householdId:IDS.household,memberIds:[IDS.actor],kind:'health_event',category:'diet',eventState:'occurred',confirmationStatus:'effective',householdEvent:false,currentVersion:1},text:'虚构饮食',evidenceSourceIds:[IDS.source]}],truncated:false,truncationReasons:[],coverage:{candidateCount:1,expandedCount:1,includedCount:1}};}};
 registry.register(createHealthContextTool({retrieval:retrieval as unknown as import('../src/retrieval/service').RetrievalService,listMembers:async()=>[{id:IDS.actor,label:'自己'}]}));
 let calls=0;
 const coordinator=new AgentRunCoordinator({store,tools:registry,harnessProfile:defaultHarnessProfile(['health_context.search']),preserveModelReply:true,nutrition:async()=>[estimate('meal-current',250),estimate('meal-earlier',400)],model:{async invoke(_run,request){calls++;
  if(calls===1)return{protocol:MODEL_TURN_PROTOCOL,schemaVersion:1,kind:'tool_requests',requests:[{requestKey:'read-diet',tool:'health_context.search',toolVersion:1,arguments:{relatedMemberRefs:[request.members[0]!.memberRef],query:'',categories:['diet']},reasonCode:'daily_total'}]};
  if(request.purpose==='decide_next_step')return final(request,'查询后的中间草稿');
  expect(request.nutritionSummary?.groups[0]?.current.itemCount).toBe(0);
  expect(request.nutritionSummary?.groups[0]?.daily?.nutrients.energyKcal.value).toBe(650);
  return final(request,'今天已有记录合计约650千卡。');
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(store.publishedResponses.map(x=>x.message.text)).toEqual(['今天已有记录合计约650千卡。']);
 expect(store.db.rows('health_events')).toHaveLength(0);
});

async function queryTools(){
 const {AgentToolRegistry}=await import('../src/tools/registry');
 const {createHealthContextTool}=await import('../src/tools/health-context');
 const registry=new AgentToolRegistry();
 const retrieval={async retrieve(input:{queryText:string}){
  const diet=input.queryText!=='目标';
  return {items:[{candidate:{id:diet?IDS.message:IDS.source,householdId:IDS.household,memberIds:[IDS.actor],kind:diet?'health_event':'memory',...(diet?{category:'diet',eventState:'occurred'}:{}),confirmationStatus:'effective',householdEvent:false,currentVersion:1},text:diet?'虚构饮食':'虚构目标',evidenceSourceIds:[IDS.source]}],truncated:false,truncationReasons:[],coverage:{candidateCount:1,expandedCount:1,includedCount:1}};
 }};
 registry.register(createHealthContextTool({retrieval:retrieval as unknown as import('../src/retrieval/service').RetrievalService,listMembers:async()=>[{id:IDS.actor,label:'自己'}]}));
 return registry;
}
const query=(request:ModelTurnRequest,key:string,text='')=>({protocol:MODEL_TURN_PROTOCOL,schemaVersion:1 as const,kind:'tool_requests' as const,requests:[{requestKey:key,tool:'health_context.search',toolVersion:1,arguments:{relatedMemberRefs:[request.members[0]!.memberRef],query:text},reasonCode:'daily_total'}]});

test('retry after a read-only diet query rebuilds its daily ledger from persisted tool results',async()=>{
 const {SafeError}=await import('../../contracts/src/errors');
 const store=setup(),registry=await queryTools();let calls=0,fail=true,reads=0;
 const original=store.dailyDietContext;store.dailyDietContext=async()=>{reads++;return original();};
 const coordinator=new AgentRunCoordinator({store,tools:registry,harnessProfile:defaultHarnessProfile(['health_context.search']),preserveModelReply:true,nutrition:async()=>[estimate('meal-current',250),estimate('meal-earlier',400)],model:{async invoke(_run,request){
  calls++;
  if(calls===1)return query(request,'read-diet');
  if(request.purpose==='decide_next_step')return final(request,'内部草稿');
  if(fail){fail=false;throw new SafeError({code:'TEMPORARILY_UNAVAILABLE',category:'provider',retryable:true,userMessage:'稍后重试'});}
  expect(request.nutritionSummary?.groups[0]?.daily?.nutrients.energyKcal.value).toBe(650);
  return final(request,'查询累计650千卡。');
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'failed_retryable'});
 expect(store.publishedResponses).toHaveLength(0);
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(reads).toBe(2);expect(store.publishedResponses.map(item=>item.message.text)).toEqual(['查询累计650千卡。']);
 expect(store.db.rows('health_events')).toHaveLength(0);
});

test('querying a goal after diet records keeps the diet ledger for the final answer',async()=>{
 const store=setup(),registry=await queryTools();let calls=0;
 const coordinator=new AgentRunCoordinator({store,tools:registry,harnessProfile:defaultHarnessProfile(['health_context.search']),preserveModelReply:true,nutrition:async()=>[estimate('meal-current',250),estimate('meal-earlier',400)],model:{async invoke(_run,request){
  calls++;
  if(calls===1)return query(request,'read-diet');
  if(calls===2)return query(request,'read-goal','目标');
  if(request.purpose==='decide_next_step')return final(request,'内部草稿');
  expect(request.nutritionSummary?.groups[0]?.daily?.nutrients.energyKcal.value).toBe(650);
  expect(request.nutritionSummary?.groups[0]?.current.itemCount).toBe(0);
  return final(request,'累计650千卡，结合查询到的目标。');
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(store.publishedResponses.map(item=>item.message.text)).toEqual(['累计650千卡，结合查询到的目标。']);
 expect(store.db.rows('health_events')).toHaveLength(0);
});

test('failed estimate draft publishes only the committed-operation fallback and never loses the record',async()=>{
 const {SafeError}=await import('../../contracts/src/errors');
 const store=setup();let drafts=0;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),preserveModelReply:true,nutrition:async()=>[],model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step')return action(request);
  expect(request.nutritionStage).toBe('estimate');drafts++;
  throw new SafeError({code:'TEMPORARILY_UNAVAILABLE',category:'provider',retryable:true,userMessage:'临时不可用'});
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(drafts).toBe(1);expect(store.db.rows('health_events')).toHaveLength(1);expect(store.publishedResponses).toHaveLength(1);
 expect(store.snapshot.progress.fallback_template_used).toBe(true);
 expect(store.publishedResponses[0]?.message.text).not.toContain('内部草稿');
 expect(store.snapshot.progress.receipts[0]?.status).toBe('succeeded');
});

test('turn budget ending after an estimate draft does not publish it or re-execute a committed record',async()=>{
 const store=setup();let drafts=0;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),maxTurns:2,preserveModelReply:true,nutrition:async()=>[],model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step')return action(request);
  drafts++;expect(request.nutritionStage).toBe('estimate');return final(request,'绝不显示的内部营养草稿',[estimate('meal-current',250),estimate('meal-earlier',400)]);
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(drafts).toBe(1);expect(store.db.rows('health_events')).toHaveLength(1);expect(store.publishedResponses).toHaveLength(1);
 expect(store.publishedResponses[0]?.message.text).not.toContain('绝不显示的内部营养草稿');
 expect(store.snapshot.progress.final_model_error).toBe('MODEL_TURN_BUDGET_EXCEEDED');
 await coordinator.execute(IDS.household,IDS.run);expect(store.db.rows('health_events')).toHaveLength(1);expect(store.publishedResponses).toHaveLength(1);
});

test('archived model meal is not looked up or re-estimated, and retains model provenance',async()=>{
 const store=Object.assign(setup(),{async loadDietNutrition(){return{providerEstimates:[],modelEstimates:[estimate('meal-earlier',400)]};},async saveDietNutrition(_run:unknown,_context:unknown,values:import('../src/agent/types').DietNutritionArchive){return values;}});
 let lookups=0;
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,nutrition:async(_run,scope)=>{lookups++;expect(scope.groups.flatMap(g=>g.items.map(i=>i.eventRef))).toEqual(['meal-current']);return[estimate('meal-current',250)];},model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step')return action(request);
  expect(request.nutritionStage).toBe('final');expect(request.nutritionSummary!.groups[0]!.daily!.nutrients.energyKcal.value).toBe(650);
  expect(request.nutritionSummary!.groups[0]!.estimates.find(e=>e.eventRef==='meal-earlier')?.source).toBe('model');return final(request,'已存档合计650。');
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(lookups).toBe(1);expect(store.publishedResponses[0]?.message.text).toBe('已存档合计650。');
});

test('new model calculation preserves archived meals and uses the canonical first saved result',async()=>{
 const store=Object.assign(setup(),{async loadDietNutrition(){return{providerEstimates:[],modelEstimates:[estimate('meal-earlier',400)]};},async saveDietNutrition(_run:unknown,_context:unknown,values:import('../src/agent/types').DietNutritionArchive){return{...values,modelEstimates:values.modelEstimates.map(e=>e.eventRef==='meal-current'?estimate(e.eventRef,240):e)};}});
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,nutrition:async()=>[],model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step')return action(request);
  if(request.nutritionStage==='estimate')return final(request,'内部草稿',[estimate('meal-current',250),estimate('meal-earlier',999)]);
  expect(request.nutritionSummary!.groups[0]!.daily!.nutrients.energyKcal.value).toBe(640);return final(request,'首次存档值640。');
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(store.publishedResponses[0]?.message.text).toBe('首次存档值640。');
});

test('archive outage cannot erase an already committed meal',async()=>{
 const store=Object.assign(setup(),{async loadDietNutrition(){throw new Error('fictional storage outage');},async saveDietNutrition(){throw new Error('fictional storage outage');}});
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,nutrition:async()=>[estimate('meal-current',250),estimate('meal-earlier',400)],model:{async invoke(_run,request){if(request.purpose==='decide_next_step')return action(request);return final(request,'本轮已记。');}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(store.db.rows('health_events')).toHaveLength(1);expect(store.publishedResponses[0]?.message.text).toBe('本轮已记。');
});
