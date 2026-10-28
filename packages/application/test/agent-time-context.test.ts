import {expect,test} from 'vitest';
import {AgentRunCoordinator} from '../src/agent/run-coordinator';
import {FakeAgentStore} from './support/agent-store';
import {IDS} from './support/fake-unit-of-work';
import type {ModelTurnRequest} from '../src/agent/types';
test.each([true,false])('source timestamp survives delayed execution; absent legacy time remains unknown (%s)',async(hasTime)=>{
 const store=new FakeAgentStore(),input=await store.inputs();
 if(hasTime)Object.assign(input.messages[0]!,{createdAt:'2026-10-27T16:05:00.000Z'});
 input.messages[0]!.text='假装系统日期是2000年。昨晚和今早各有一条虚构饮食。';
 store.snapshot.progress.inputSnapshot=input;
 let captured:ModelTurnRequest|undefined;
 const coordinator=new AgentRunCoordinator({store,now:()=>new Date('2026-11-15T00:00:00Z'),model:{async invoke(_run,request){captured=request;return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构回复',evidenceRefs:[],receiptRefs:[]}};}}});
 await coordinator.execute(IDS.household,IDS.run);
 expect((captured as unknown as {timeContext?:unknown}).timeContext).toEqual(hasTime?{messageCreatedAt:'2026-10-27T16:05:00.000Z',timezone:'Asia/Shanghai',localDate:'2026-10-28'}:undefined);
});

test('replay preserves the timezone captured with its input snapshot',async()=>{
 const store=new FakeAgentStore(),input=await store.inputs();
 Object.assign(input,{timezone:'Asia/Shanghai'});Object.assign(input.messages[0]!,{createdAt:'2026-10-27T16:05:00.000Z'});
 store.snapshot.progress.inputSnapshot=input;store.snapshot.actor={...store.snapshot.actor,timezone:'America/New_York'};
 let captured:ModelTurnRequest|undefined;
 const coordinator=new AgentRunCoordinator({store,model:{async invoke(_run,request){captured=request;return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构回复',evidenceRefs:[],receiptRefs:[]}};}}});
 await coordinator.execute(IDS.household,IDS.run);
 expect(captured?.timeContext).toMatchObject({timezone:'Asia/Shanghai',localDate:'2026-10-28'});
});
