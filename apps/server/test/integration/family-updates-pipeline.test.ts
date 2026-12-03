import {afterAll,beforeAll,beforeEach,expect,test} from 'vitest';
import {createDatabase,type Database} from '@home-health/infrastructure';
import {AgentRunCoordinator,createReliableMessageIngress,defaultHarnessProfile} from '@home-health/application';
import {assembleHarnessTurn} from '../../../../packages/application/src/agent/prompt-assembler';
import {createTestDatabase,migrateTestDatabase,resetTestDatabase,closeTestDatabase,createFictionalHousehold,createTestSession,type TestDatabaseContext} from '@home-health/test-support';
let raw:TestDatabaseContext,db:Database;
beforeAll(async()=>{raw=await createTestDatabase();await migrateTestDatabase(raw);db=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(()=>resetTestDatabase(raw));afterAll(async()=>{await db.close();await resetTestDatabase(raw);await closeTestDatabase(raw);});
test('real chat run includes only scoped activity and selected skill; replay preserves the reply',async()=>{
 const f=await createFictionalHousehold(db),session=await createTestSession(db,f.household.id,f.operator.id);
 await db.repositories.conversations.create(f.household.id,{ownerMemberId:f.operator.id});
 const text='其他成员最近怎么样？',sent=await createReliableMessageIngress(db.messageStore).submit({householdId:f.household.id,operatorMemberId:f.operator.id,sessionId:session.sessionId},{schemaVersion:1,clientMessageKey:'fictional-family',text});
 let calls=0;
 const profile=defaultHarnessProfile();
 const coordinator=new AgentRunCoordinator({store:db.agentRuns,harnessProfile:profile,model:{async invoke(_run,request){
  calls++;expect(request.availableActions).toEqual([]);expect(_run.allowedActions.size).toBe(0);expect(request.familyUpdates?.activity).toHaveLength(1);
  expect(request.familyUpdates?.activity[0]).toMatchObject({canChat:false,lastChatAt:null,longChatGap:false});
  const prompt=assembleHarnessTurn(profile,'decision',request);const body=JSON.parse(prompt.messages[1].content);
  expect(body.activeSkill).toMatchObject({id:'family-updates',mode:'overview'});
  expect(body.sections.find((s:{name:string})=>s.name==='currentMessage').data.text).toBe(text);
  return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构模型原文：最近没收到特别需要留意的新情况。',evidenceRefs:[],receiptRefs:[]}};
 }}});
 expect((await coordinator.execute(f.household.id,sent.run.id)).status).toBe('completed');
 expect((await coordinator.execute(f.household.id,sent.run.id)).status).toBe('completed');expect(calls).toBe(1);
 const saved=await db.agentRuns.load(f.household.id,sent.run.id);expect(saved.progress.inputSnapshot?.familyActivity).toHaveLength(2);
 expect(saved.progress.finalResponse?.message.text).toBe('虚构模型原文：最近没收到特别需要留意的新情况。');
},30000);
