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
