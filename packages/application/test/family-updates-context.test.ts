import { expect,test } from 'vitest';
import { AgentRunCoordinator } from '../src/agent/run-coordinator';
import { defaultHarnessProfile } from '../src/agent/harness-profile';
import { FakeAgentStore } from './support/agent-store';
import { IDS } from './support/fake-unit-of-work';
import type { ModelTurnRequest } from '../src/agent/types';
test('skill uses frozen source time, only selected members and preserves the model reply',async()=>{
 const store=new FakeAgentStore(),input=await store.inputs();
 input.messages[0]!.text='其他成员最近怎么样？';input.messages[0]!.createdAt='2026-09-20T02:00:00Z';
 input.familyActivity=[{memberId:IDS.child,canChat:false,lastChatAt:null,recentChatDates:[],lastHealthReportAt:'2026-09-19T03:00:00Z'},{memberId:IDS.actor,canChat:true,lastChatAt:'2026-01-01T01:00:00Z',recentChatDates:[],lastHealthReportAt:null}];
 store.snapshot.progress.inputSnapshot=input;let captured:ModelTurnRequest|undefined;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),now:()=>new Date('2027-01-01'),model:{async invoke(_run,request){captured=request;expect(request.availableActions).toEqual([]);expect(_run.allowedActions.size).toBe(0);return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构模型自然回复。',evidenceRefs:[],receiptRefs:[]}};}}});
 await coordinator.execute(IDS.household,IDS.run);
 expect(captured?.familyUpdates).toMatchObject({id:'family-updates',mode:'overview',activity:[{memberRef:'member-2',canChat:false,longChatGap:false,daysSinceLastKnownUpdate:0}]});
 expect(captured?.familyUpdates?.activity).toHaveLength(1);
 expect(store.responses[0]?.message.text).toBe('虚构模型自然回复。');
 expect(captured?.messages[0]?.text).toBe('其他成员最近怎么样？');
});

test.each([false,true])('detail followups keep the previously named child (chain=%s)',async(chain)=>{
 const store=new FakeAgentStore(),input=await store.inputs();
 input.messages.unshift({id:'prior',sourceId:'prior-source',role:'user',text:'孩子最近怎样？'});
 if(chain)input.messages.splice(1,0,{id:'prior-detail',sourceId:'detail-source',role:'user',text:'体重多少？'});
 input.messages.at(-1)!.text=chain?'哪天称的？':'体重多少？';input.messages.at(-1)!.createdAt='2026-09-20T02:00:00Z';store.snapshot.progress.inputSnapshot=input;
 let captured:ModelTurnRequest|undefined;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){captured=request;expect(request.availableActions).toEqual([]);expect(_run.allowedActions.size).toBe(0);return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构回复',evidenceRefs:[],receiptRefs:[]}};}}});
 await coordinator.execute(IDS.household,IDS.run);
 expect(captured?.memberScope?.targetMemberRefs).toEqual(['member-2']);
 expect(captured?.familyUpdates?.mode).toBe('detail');
});

test('asking who has not chatted selects the household instead of an unresolved person',async()=>{
 const store=new FakeAgentStore(),input=await store.inputs();input.messages[0]!.text='谁好久没来聊天了？';store.snapshot.progress.inputSnapshot=input;
 let captured:ModelTurnRequest|undefined;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){captured=request;return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构回复',evidenceRefs:[],receiptRefs:[]}};}}});
 await coordinator.execute(IDS.household,IDS.run);expect(captured?.memberScope).toMatchObject({status:'resolved',targetMemberRefs:['member-1','member-2']});
});

test.each([['谁记录的，记录的啥'],['谁记的？','每个都看一下']])('keeps other members on a read-only follow-up %s',async(...questions)=>{
 const store=new FakeAgentStore(),input=await store.inputs();
 input.messages[0]!.text=questions.pop()!;
 const history=['其他人最近有消息吗？',...questions];
 input.messages.unshift(...history.map((text,i)=>({id:'q'+i,sourceId:'s'+i,role:'user' as const,text})));
 store.snapshot.progress.inputSnapshot=input;
 let captured:ModelTurnRequest|undefined;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){
  captured=request;
  return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'没有可核实的记录。',evidenceRefs:[],receiptRefs:[]}};
 }}});
 await coordinator.execute(IDS.household,IDS.run);
 expect(captured?.memberScope?.targetMemberRefs).toEqual(['member-2']);
 expect(captured?.familyUpdates?.mode).toBe('detail');
 expect(captured?.availableActions).toEqual([]);
});
