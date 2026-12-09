import {afterEach,expect,test,vi} from 'vitest';
import {AgentRunCoordinator} from '../src/agent/run-coordinator';
import {ContextAssembler} from '../src/agent/context-assembler';
import {FakeAgentStore} from './support/agent-store';
import {IDS} from './support/fake-unit-of-work';
import {proposal} from './support/agent';
import {MODEL_TURN_PROTOCOL,ModelTurnOutputSchema} from '../../contracts/src/model-turn';
import {parseOrThrow} from '../../contracts/src/common';
import {SafeError} from '../../contracts/src/errors';
import type {ModelTurnRequest} from '../src/agent/types';

afterEach(()=>vi.restoreAllMocks());
function activated(){
 const assemble=ContextAssembler.prototype.assemble;
 vi.spyOn(ContextAssembler.prototype,'assemble').mockImplementation(async function(this:ContextAssembler,...args){return {...await assemble.apply(this,args),dietSkill:{id:'diet',version:1,reason:'test-current-meal'}};});
 return new FakeAgentStore();
}
const reply=(request:ModelTurnRequest,status?:string,text='虚构自然回复')=>({protocol:MODEL_TURN_PROTOCOL,schemaVersion:1 as const,kind:'final_response' as const,...(status?{dietWriteStatus:status}:{}),message:{text,evidenceRefs:[],receiptRefs:request.priorReceipts.map(receipt=>receipt.receiptRef)}});
function record(request:ModelTurnRequest,diet=true,foreign=false){return{protocol:MODEL_TURN_PROTOCOL,schemaVersion:1 as const,kind:'action_proposals' as const,proposals:[{...proposal(),sourceRefs:[request.messages[0]!.evidenceRef],payload:{...proposal().payload,relatedMemberRefs:[foreign?'foreign-member':request.members[0]!.memberRef],eventKind:diet?'diet' as const:'daily_health' as const,eventState:'occurred' as const,details:{items:[{name:'虚构面包',amount:100,unit:'克'}]}}}]};}
function asOutput(value:unknown){return parseOrThrow(ModelTurnOutputSchema,value);}

test('diet status extends final-response contract without breaking legacy replies',()=>{
 const req={priorReceipts:[]} as unknown as ModelTurnRequest;
 expect(()=>asOutput(reply(req))).not.toThrow();
 for(const status of ['not_requested','cancelled','needs_clarification','recorded','failed'])expect(()=>asOutput(reply(req,status))).not.toThrow();
 expect(()=>asOutput(reply(req,'invented'))).toThrow();
});

test('missing decision status gets one repair without publishing the rejected draft',async()=>{
 const store=activated();let calls=0;
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){calls++;if(calls===1)return asOutput(reply(request,undefined,'不能发布的草稿'));expect(request.dietRetryReason).toBe('DIET_STATUS_REQUIRED');return asOutput(reply(request,'cancelled','那就不记录。'));}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(calls).toBe(2);expect(store.snapshot.progress.dietRepairAttempts).toBe(1);
 expect(store.publishedResponses.map(x=>x.message.text)).toEqual(['那就不记录。']);expect(store.db.rows('health_events')).toHaveLength(0);
});

test('unsupported recorded claim fails after one repair and never fabricates an action',async()=>{
 const store=activated();let calls=0;
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){calls++;return asOutput(reply(request,'recorded','已经记好了。'));}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'failed_terminal'});
 expect(calls).toBe(2);expect(store.snapshot.progress.dietRepairAttempts).toBe(1);expect(store.publishedResponses).toHaveLength(0);expect(store.db.rows('health_events')).toHaveLength(0);
});

test('repair allowance survives a provider retry instead of resetting per execute',async()=>{
 const store=activated();let calls=0;
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){calls++;if(calls===2)throw new SafeError({code:'TEMPORARY_PROVIDER_FAILURE',category:'provider',retryable:true,userMessage:'临时失败'});return asOutput(reply(request));}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'failed_retryable'});
 expect(store.snapshot.progress.dietRepairAttempts).toBe(1);
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'failed_terminal'});
 expect(calls).toBe(3);expect(store.publishedResponses).toHaveLength(0);
});

test.each(['not_requested','cancelled','needs_clarification'])('%s is a valid no-write result',async status=>{
 const store=activated();const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){return asOutput(reply(request,status));}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(store.db.rows('health_events')).toHaveLength(0);expect(store.publishedResponses[0]?.message.text).toBe('虚构自然回复');
});

test('a successful diet action supports recorded and replay does not duplicate it',async()=>{
 const store=activated();let calls=0;
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){calls++;return request.purpose==='decide_next_step'?record(request):asOutput(reply(request,'recorded','面包记好了。'));}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(store.snapshot.progress.fallback_template_used).not.toBe(true);expect(store.publishedResponses[0]?.message.text).toBe('面包记好了。');
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(calls).toBe(2);expect(store.db.rows('health_events')).toHaveLength(1);
});

test('a non-diet receipt cannot support a recorded diet claim',async()=>{
 const store=activated();const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){return request.purpose==='decide_next_step'?record(request,false):asOutput(reply(request,'recorded','饮食已经记好。'));}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 expect(store.snapshot.progress.final_model_error).toBe('DIET_RECEIPT_REQUIRED');expect(store.publishedResponses[0]?.message.text).not.toBe('饮食已经记好。');
 expect(store.db.rows('health_events')).toHaveLength(1);
});

test('foreign member references cannot create the receipt needed by recorded',async()=>{
 const store=activated();const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){return record(request,true,true);}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'failed_terminal'});expect(store.publishedResponses).toHaveLength(0);expect(store.db.rows('health_events')).toHaveLength(0);
});

test('exhausted turn budget does not publish a missing-status draft',async()=>{
 const store=activated();const coordinator=new AgentRunCoordinator({store,maxTurns:1,preserveModelReply:true,model:{async invoke(_run,request){return asOutput(reply(request));}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'failed_terminal'});expect(store.publishedResponses).toHaveLength(0);expect(store.snapshot.progress.dietRepairAttempts).toBe(1);
});


test('a previous run receipt is not proof that this turn recorded anything',async()=>{
 const store=activated(),inputs=store.inputs.bind(store);
 store.inputs=async()=>({...await inputs(),previousRunReceipts:[{receiptRef:'old-receipt',proposalKey:'old-meal',action:'health_event.record',status:'succeeded',result:{objectRef:'old-object',currentVersion:1,eventKind:'diet',summary:'旧饮食'}}]});
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){const value=reply(request,'recorded');value.message.receiptRefs=['old-receipt'];return asOutput(value);}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'failed_terminal'});expect(store.publishedResponses).toHaveLength(0);expect(store.db.rows('health_events')).toHaveLength(0);
});

test('a successful composite diet receipt supports recorded',async()=>{
 const store=activated();const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){
  if(request.purpose!=='decide_next_step')return asOutput(reply(request,'recorded'));
  const base=record(request).proposals[0]!;
  return {protocol:MODEL_TURN_PROTOCOL,schemaVersion:1,kind:'action_proposals',proposals:[{proposalKey:'shared-meal',action:'health_event.composite_record',actionVersion:1,sourceRefs:base.sourceRefs,payload:{commonEvent:{relatedMemberRefs:request.members.map(m=>m.memberRef),eventKind:'diet',occurredAt:base.payload.occurredAt,statementKind:'family_report',detailsSchemaVersion:1,details:{food:'虚构面包'}},memberDetails:request.members.map(m=>({memberRef:m.memberRef,detailSchemaVersion:1,details:{food:'虚构面包',amount:50,unit:'克'}}))}}]};
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(store.snapshot.progress.fallback_template_used).not.toBe(true);expect(store.publishedResponses[0]?.dietWriteStatus).toBe('recorded');expect(store.db.rows('health_events')).toHaveLength(1);
});

test('a successful diet correction supports recorded without a duplicate event',async()=>{
 const store=activated();const first=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){return request.purpose==='decide_next_step'?record(request):asOutput(reply(request,'recorded'));}}});
 expect(await first.execute(IDS.household,IDS.run)).toEqual({status:'completed'});
 const event=store.db.rows('health_events')[0]!;const inputs=store.inputs.bind(store);
 store.snapshot.status='queued';store.snapshot.progress={receipts:[]};store.inputs=async()=>({...await inputs(),previousRunBindings:{'previous-diet':event.id}});
 const correction=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){
  if(request.purpose!=='decide_next_step')return asOutput(reply(request,'recorded','已更正为80克。'));
  return{protocol:MODEL_TURN_PROTOCOL,schemaVersion:1,kind:'action_proposals',proposals:[{proposalKey:'correct-meal',action:'health_event.correct',actionVersion:1,sourceRefs:[request.messages[0]!.evidenceRef],payload:{target:{targetRef:'previous-diet',expectedVersion:1},correctionReason:'份量更正',replace:{details:{food:'虚构面包',amount:80,unit:'克'}}}}]};
 }}});
 expect(await correction.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(store.snapshot.progress.fallback_template_used).not.toBe(true);expect(store.publishedResponses.at(-1)?.message.text).toBe('已更正为80克。');expect(store.db.rows('health_events')).toHaveLength(1);
});

test('cancellation during the repair does not publish the rejected draft or later output',async()=>{
 const store=activated(),abort=new AbortController();let calls=0;
 const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){calls++;if(calls===2)abort.abort();return asOutput(reply(request));}}});
 expect(await coordinator.execute(IDS.household,IDS.run,{signal:abort.signal})).toEqual({status:'cancelled'});expect(calls).toBe(2);expect(store.publishedResponses).toHaveLength(0);expect(store.db.rows('health_events')).toHaveLength(0);
});


test('an explicitly requested planned diet write is a real write, not actual intake',async()=>{
 const store=activated();const coordinator=new AgentRunCoordinator({store,preserveModelReply:true,model:{async invoke(_run,request){
  if(request.purpose!=='decide_next_step')return asOutput(reply(request,'recorded','饮食计划已保存。'));
  const output=record(request);return{...output,proposals:output.proposals.map(proposal=>({...proposal,payload:{...proposal.payload,eventState:'planned' as const}}))};
 }}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(store.snapshot.progress.fallback_template_used).not.toBe(true);expect(store.publishedResponses[0]?.message.text).toBe('饮食计划已保存。');expect(store.db.rows('health_events')[0]?.eventState).toBe('planned');
});
