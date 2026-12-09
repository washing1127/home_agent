import {expect,test} from 'vitest';
import {AgentRunCoordinator} from '../src/agent/run-coordinator';
import {FakeAgentStore} from './support/agent-store';
import {IDS} from './support/fake-unit-of-work';
import type {ModelTurnRequest} from '../src/agent/types';
import {dialogueGroups} from '../src/agent/conversation-window';

test('earlier photo remains linked to its original message, not the follow-up current input',async()=>{
 const store=new FakeAgentStore(),input=await store.inputs();
 input.messages.unshift({id:'photo',sourceId:'photo-source',text:'',role:'user',createdAt:'2026-12-09T03:43:00.000Z'},
  {id:'derivative',sourceId:'derivative-source',text:'图片识别：米饭和鸡肉',role:'user',createdAt:'2026-12-09T03:43:00.000Z',parentMessageId:'photo'});
 input.messages.at(-1)!.text='中午发的照片就是今天的午餐';
 store.snapshot.progress.inputSnapshot=input;
 let captured:ModelTurnRequest|undefined;
 await new AgentRunCoordinator({store,model:{async invoke(_run,request){captured=request;return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构回复',evidenceRefs:[],receiptRefs:[]}};}}}).execute(IDS.household,IDS.run);
 expect(captured?.messages[1]).toMatchObject({parentMessageRef:'evidence-1',evidenceRef:'evidence-2',createdAt:'2026-12-09T03:43:00.000Z'});
 expect(captured?.currentMessageRef).toBe('evidence-3');
 expect(captured?.attachmentMessageRefs).toEqual([]);
});

test('dialogue grouping drops an orphan derivative and keeps attachment parent and child together',()=>{
 const orphan={role:'user' as const,evidenceRef:'orphan',parentMessageRef:'missing'};
 const parent={role:'user' as const,evidenceRef:'parent'};
 const child={role:'user' as const,evidenceRef:'child',parentMessageRef:'parent'};
 const reply={role:'assistant' as const,evidenceRef:'reply'};
 expect(dialogueGroups([orphan,reply,parent,child,reply])).toEqual([[parent,child,reply]]);
});
