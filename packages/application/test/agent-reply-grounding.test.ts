import { expect, test } from 'vitest';
import type { ActionProposal, ExecutionReceipt } from '../../contracts/src/actions';
import { proposal } from './support/agent';
import { AgentRunCoordinator } from '../src/agent/run-coordinator';
import { defaultHarnessProfile } from '../src/agent/harness-profile';
import { FakeAgentStore } from './support/agent-store';
import { IDS } from './support/fake-unit-of-work';

async function grounding() {
  const module = await import('../src/agent/reply-renderer');
  expect('groundFinalReply' in module, 'trusted receipt grounding must exist').toBe(true);
  return (module as typeof import('../src/agent/reply-renderer')).groundFinalReply;
}
const meal = (): Extract<ActionProposal, { action: 'health_event.record' }> => ({ ...proposal(), proposalKey: 'meal', payload: { ...proposal().payload, eventKind: 'diet', details: { meal: '午餐', food: '虚构粥', amount: '一碗' } } });
test('old weight summary cannot replace this turn’s saved meal even when receiptRefs are complete', async () => {
  const ground = await grounding(), receipt: ExecutionReceipt = { receiptRef: 'receipt-meal', proposalKey: 'meal', action: 'health_event.record', status: 'succeeded', result: { summary: '操作已完成。' } };
  const result = ground('之前体重为 70 公斤。', [receipt], [meal()], [{ memberRef: 'child', label: '虚构孩子' }]);
  expect(result).toContain('已记录'); expect(result).toContain('午餐'); expect(result).toContain('虚构粥'); expect(result).toContain('一碗'); expect(result).toContain('虚构孩子');
  expect(result).not.toContain('70 公斤'); expect(result).not.toContain('receipt-meal');
});
test.each(['needs_confirmation', 'unknown', 'failed_terminal', 'not_executed_superseded'] as const)('grounding reports %s without promoting a candidate to a saved fact', async status => {
  const ground = await grounding(), receipt: ExecutionReceipt = { receiptRef: 'receipt-meal', proposalKey: 'meal', action: 'health_event.record', status, ...(status === 'needs_confirmation' ? { confirmation: { confirmationRef: 'confirmation-1', prompt: '请确认', allowedResponses: ['approve'] } } : {}) };
  const result = ground('已经保存好了。', [receipt], [meal()], []);
  expect(result).not.toContain('已记录'); expect(result).not.toContain('已经保存'); expect(result).not.toContain('receipt-');
  expect(result).toContain(status === 'needs_confirmation' ? '尚未生效' : status === 'unknown' ? '结果未知' : status === 'failed_terminal' ? '未完成' : '未执行');
});

test.each(['old_summary', 'provider_failure'] as const)('coordinator grounds committed meals after %s without a duplicate write', async mode => {
  const store = new FakeAgentStore(); let decisions = 0;
  const agent = new AgentRunCoordinator({ store, harnessProfile: defaultHarnessProfile(), model: { async invoke(_run, request) {
    if (request.purpose === 'decide_next_step') { decisions++; return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'action_proposals', proposals: [{ ...meal(), sourceRefs: [request.messages[0]!.evidenceRef], payload: { ...(meal() as Extract<ActionProposal, { action: 'health_event.record' }>).payload, relatedMemberRefs: [request.members[1]!.memberRef] } }] }; }
    if (mode === 'provider_failure') throw new Error('fictional provider failure');
    return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '旧体重为70公斤。', evidenceRefs: [], receiptRefs: request.priorReceipts.map(item => item.receiptRef) } };
  } } });
  expect(await agent.execute(IDS.household, IDS.run)).toMatchObject({ status: 'completed' });
  expect(store.responses[0]!.message.text).toContain('虚构粥'); expect(store.responses[0]!.message.text).not.toContain('70公斤');
  expect(store.db.rows('health_events')).toHaveLength(1); expect(decisions).toBe(1);
  expect(store.responses[0]!.message.text).toContain('营养估算暂不可用');
});

test('many receipts retain every result within the final message contract', async () => {
  const ground = await grounding(), proposals = Array.from({length:128},(_,index)=>({...meal(),proposalKey:`meal-${index}`,payload:{...meal().payload,details:{food:'虚构食物'.repeat(1000)}}}));
  const receipts: ExecutionReceipt[] = proposals.map(item=>({receiptRef:`receipt-${item.proposalKey}`,proposalKey:item.proposalKey,action:'health_event.record',status:'succeeded'}));
  const text=ground('旧总结',receipts,proposals,[]);
  expect(text.length).toBeLessThanOrEqual(16_000); expect(text.split('\n')).toHaveLength(128);
});

test('exhausting the final model turn still publishes the already committed meal result', async () => {
  const store = new FakeAgentStore(),profile=defaultHarnessProfile();profile.limits.maxTurns=1;
  const agent=new AgentRunCoordinator({store,harnessProfile:profile,model:{async invoke(_run,request){return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[{...meal(),sourceRefs:[request.messages[0]!.evidenceRef],payload:{...meal().payload,relatedMemberRefs:[request.members[1]!.memberRef]}}]};}}});
  expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
  expect(store.responses[0]?.message.text).toContain('虚构粥');expect(store.db.rows('health_events')).toHaveLength(1);
});

test('correction summaries name every changed subject, time and state', async () => {
  const ground=await grounding(),change:ActionProposal={proposalKey:'correct',action:'health_event.correct',actionVersion:1,sourceRefs:['source'],payload:{target:{targetRef:'object-1'},correctionReason:'虚构更正',replace:{relatedMemberRefs:['member-2'],occurredAt:{originalExpression:'昨天',precision:'day'},eventState:'cancelled'}}};
  const text=ground('已更正',[{receiptRef:'receipt-correct',proposalKey:'correct',action:'health_event.correct',status:'succeeded'}],[change],[{memberRef:'member-2',label:'虚构乙'}]);
  expect(text).toContain('虚构乙');expect(text).toContain('昨天');expect(text).toContain('已取消');expect(text).not.toContain('cancelled');
});

test('confirmation modification includes the final candidate value and member', async () => {
  const ground=await grounding(),candidate={...meal().payload,eventKind:'measurement' as const,relatedMemberRefs:['member-2'],details:{type:'weight',value:71,unit:'kg'}};
  const change:ActionProposal={proposalKey:'confirm',action:'confirmation.resolve',actionVersion:1,sourceRefs:['source'],payload:{confirmationRef:'confirmation-1',decision:'modify',modifiedPayload:candidate}};
  const text=ground('已确认',[{receiptRef:'receipt-confirm',proposalKey:'confirm',action:'confirmation.resolve',status:'succeeded'}],[change],[{memberRef:'member-2',label:'虚构乙'}],[{confirmationRef:'confirmation-1',action:'health_event.record',status:'not_effective',payload:{...candidate,details:{type:'weight',value:70,unit:'kg'}}}]);
  expect(text).toContain('虚构乙');expect(text).toContain('71');expect(text).not.toContain('70');expect(text).toContain('体重');
});

test('successful meal includes validated nutrition and server-calculated daily total', async()=>{
 const store=new FakeAgentStore();
 const context={coverageNotes:[],groups:[{memberRef:'member-2',date:'2026-10-27',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'diet-old',isCurrent:false,details:{food:'虚构早餐'},intakeStatus:'reported' as const},{eventRef:'diet-new',isCurrent:true,details:{food:'虚构午餐'},intakeStatus:'reported' as const}]}]};
 Object.assign(store,{dailyDietContext:async()=>context});
 const agent=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step')return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[{...meal(),sourceRefs:[request.messages[0]!.evidenceRef],payload:{...meal().payload,relatedMemberRefs:[request.members[1]!.memberRef]}}]};
  expect(request.nutritionContext).toEqual(context);
  return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',nutritionEstimates:context.groups[0]!.items.map(item=>({eventRef:item.eventRef,energyKcal:300,proteinGrams:10,carbohydrateGrams:40,fatGrams:10,assumptions:'虚构标准份量'})),message:{text:'已记录。',evidenceRefs:[],receiptRefs:request.priorReceipts.map(item=>item.receiptRef)}};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed'});
 expect(store.responses[0]?.message.text).toContain('热量约300千卡');
 expect(store.responses[0]?.message.text).toMatch(/(?:今日|2026-10-27)累计热量约600千卡/);
 expect(store.db.rows('health_events')).toHaveLength(1);
});

test.each([true,false])('compact meals preserve other action statuses and optional advice, coverage=%s',async(currentEntriesComplete)=>{
 const store=new FakeAgentStore();
 const context={currentEntriesComplete,coverageNotes:[],groups:[{memberRef:'member-2',date:'2026-10-27',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'diet-new',isCurrent:true,details:{meal:'早餐',foods:[{name:'虚构包子',amount:3,unit:'个'},{name:'虚构粥',amount:1,unit:'碗'}]},intakeStatus:'reported' as const}]}]};
 Object.assign(store,{dailyDietContext:async()=>context});
 const agent=new AgentRunCoordinator({store,now:()=>new Date('2026-10-27T02:00:00Z'),harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){
  if(request.purpose==='decide_next_step'){
   const diet={...meal(),sourceRefs:[request.messages[0]!.evidenceRef],payload:{...meal().payload,relatedMemberRefs:[request.members[1]!.memberRef]}};
   return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[diet,{...diet,proposalKey:'sleep',payload:{...diet.payload,eventKind:'sleep',details:{duration:8}}},{...diet,proposalKey:'medical',payload:{...diet.payload,eventKind:'medical',details:{diagnosis:'虚构待核实'}}}]};
  }
  return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',nutritionEstimates:[{eventRef:'diet-new',energyKcal:600,proteinGrams:18,carbohydrateGrams:95,fatGrams:12,assumptions:'虚构份量'}],nutritionAdvice:'如果这餐蔬菜较少，下一餐可以搭配一些蔬菜。',message:{text:'记录成功，今日累计9999千卡。',evidenceRefs:[],receiptRefs:request.priorReceipts.map(item=>item.receiptRef)}};
 }}});
 expect(await agent.execute(IDS.household,IDS.run)).toMatchObject({status:'completed_needs_confirmation'});
 const text=store.responses[0]!.message.text;
 expect(text).toContain('今日累计热量约600千卡');expect(text).toContain('虚构包子3个，虚构粥1碗');
 expect(text).toContain('睡眠');expect(text).toContain('等待确认，尚未生效');
 expect(text).toContain('\n\n如果这餐蔬菜较少');expect(text).not.toContain('9999');
 if(currentEntriesComplete)expect(text).not.toContain('食物：');else expect(text).toContain('食物：');
});
