import {expect,test} from 'vitest';
import {AgentRunCoordinator} from '../src/agent/run-coordinator';
import {defaultHarnessProfile} from '../src/agent/harness-profile';
import {FakeAgentStore} from './support/agent-store';
import {IDS} from './support/fake-unit-of-work';
import {proposal} from './support/agent';
import type {JsonValue} from '../../contracts/src/common';
import {MODEL_TURN_PROTOCOL} from '../../contracts/src/model-turn';

const envelope={protocol:MODEL_TURN_PROTOCOL,schemaVersion:1} as const;
async function replay(text:string,details:JsonValue,firstDay:string,repair:boolean,reference?:{member:string;day:string;meal:string;amount:string}){

 const store=new FakeAgentStore(),input=await store.inputs();
 input.messages[0]!.text=text;
 input.messages[0]!.createdAt='2028-02-29T16:02:00Z';
 input.timezone='Asia/Shanghai';
 store.inputs=async()=>input;
 if(reference){
  store.snapshot.progress.retrievalContext=[{
   kind:'health_event',category:'diet',status:'effective',eventState:'occurred',memberRefs:[reference.member],
   occurredAt:reference.day+'T04:00:00Z',timezone:'Asia/Shanghai',timePrecision:'day',householdEvent:false,
   currentVersion:1,text:'虚构历史午餐',details:{meal:reference.meal,items:[{name:'燕麦',amount:reference.amount}]},
   evidenceRefs:['source-meal'],targetRef:'meal-1'
  }];
 }
 const steps:string[]=[];
 const agent=new AgentRunCoordinator({store,preserveModelReply:true,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,r){
  steps.push(r.purpose);
  if(r.purpose==='decide_next_step'){
   const corrected=repair&&steps.length>1;
   return {...envelope,kind:'action_proposals',proposals:[{...proposal(),sourceRefs:[r.currentMessageRef!],payload:{
    ...proposal().payload,eventKind:'diet',relatedMemberRefs:[r.identity!.operatorMemberRef],statementKind:'self_report',
    occurredAt:{precision:'day',originalExpression:'午餐',localDate:corrected?'2028-02-29':firstDay,timezone:'Asia/Shanghai'},
    details:corrected?{items:[{name:'燕麦',amount:'一碗'}]}:details
   }}]};
  }
  const recorded=r.priorReceipts.length>0;
  if(!recorded){expect(r.availableActions).toEqual([]);expect(r.availableTools).toEqual([]);}
  return {...envelope,kind:'final_response',dietWriteStatus:recorded?'recorded':'needs_clarification',
   message:{text:recorded?'记下了。':'还没记，请补充餐食信息。',evidenceRefs:[],receiptRefs:r.priorReceipts.map(x=>x.receiptRef)}};
 }}});
 for(let i=0;i<2;i++) expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 return {steps,events:store.db.rows('health_events'),answers:store.responses.map(x=>x.message.text)};
}
test('an unresolved reference meal cannot create a placeholder even after a repeated proposal',async()=>{
 const result=await replay('今天午餐和昨天一样',{meal:'午餐',note:'同昨日'},'2028-03-01',false);
 expect(result.events).toHaveLength(0);
 expect(result.steps).toEqual(['decide_next_step','decide_next_step','compose_final_response']);
 expect(result.answers).toEqual(['还没记，请补充餐食信息。']);
});
test('a conflicting source day is reviewed before execution across local midnight',async()=>{
 const result=await replay('昨天午餐吃了一碗燕麦',{food:'燕麦',amount:'一碗'},'2028-03-01',true);
 expect(result.steps).toEqual(['decide_next_step','decide_next_step','compose_final_response']);
 expect(result.events).toHaveLength(1);
 expect(result.answers).toEqual(['记下了。']);
});
test('a detailed meal copied to today is not reassigned to its reference date',async()=>{
 const result=await replay('今天午餐和昨天一样',{meal:'午餐',items:[{name:'燕麦',amount:'一碗'}]},'2028-03-01',false,
  {member:'member-1',day:'2028-02-29',meal:'午餐',amount:'一碗'});
 expect(result.steps).toEqual(['decide_next_step','compose_final_response']);
 expect(result.events).toHaveLength(1);
});

test.each([
 {member:'member-2',day:'2028-02-29',meal:'午餐',amount:'一碗'},
 {member:'member-1',day:'2028-02-28',meal:'午餐',amount:'一碗'},
 {member:'member-1',day:'2028-02-29',meal:'晚餐',amount:'一碗'},
 {member:'member-1',day:'2028-02-29',meal:'午餐',amount:'两碗'},
 undefined
])('meal reuse must match the operator, date, meal and portion in available evidence: %o',async ref=>{
 const result=await replay('今天午餐和昨天一样',{meal:'午餐',items:[{name:'燕麦',amount:'一碗'}]},'2028-03-01',false,ref);
 expect(result.events).toHaveLength(0);
});

test('a failed review of the local day never writes a record under the wrong day',async()=>{
 const result=await replay('昨天午餐吃了一碗燕麦',{food:'燕麦',amount:'一碗'},'2028-03-01',false);
 expect(result.events).toHaveLength(0);
 expect(result.answers).toEqual(['还没记，请补充餐食信息。']);
});

test('numbers exclude product identifiers and keep quantities and actual negative signs',async()=>{
 const {reportedNumbers}=await import('../src/agent/turn-facts');
 expect(reportedNumbers('Omega-3、维生素B12、辅酶Q10，5 ml，-2，20kg，3x10次')).toEqual({reportedNumbers:['5ml','-2','20kg','3','10次']});
});
