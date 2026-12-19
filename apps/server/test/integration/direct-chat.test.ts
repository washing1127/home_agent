import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { AgentRunCoordinator, createReliableMessageIngress, defaultHarnessProfile } from '@home-health/application';
import { createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, createFictionalHousehold, createTestSession, type TestDatabaseContext } from '@home-health/test-support';

let context: TestDatabaseContext, database: Database;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });
async function fixture() {
  const family = await createFictionalHousehold(database);
  const session = await createTestSession(database, family.household.id, family.operator.id);
  await database.repositories.conversations.create(family.household.id, { ownerMemberId: family.operator.id });
  return { ...family, identity: { householdId: family.household.id, operatorMemberId: family.operator.id, sessionId: session.sessionId } };
}


test.each([false,true])('real database directly records memories and measurements; final failure=%s',async failure=>{
 const f=await fixture(),r=database.repositories;
 const sent=await createReliableMessageIngress(database.messageStore).submit(f.identity,{schemaVersion:1,clientMessageKey:'direct-fictional',text:'相关成员体重64公斤，喜欢清淡饮食。'});
 let decisions=0;
 const original='已经记下了。\n\n继续保持清淡饮食即可。';
 const coordinator=new AgentRunCoordinator({store:database.agentRuns,preserveModelReply:true,harnessProfile:defaultHarnessProfile(),model:{async invoke(run,request){
  if(request.purpose==='decide_next_step'){
   decisions++;const ref=[...run.memberRefs].find(([,id])=>id===f.subject.id)![0];
   return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[
    {proposalKey:'weight',action:'health_event.record',actionVersion:1,sourceRefs:[request.currentMessageRef!],payload:{relatedMemberRefs:[ref],eventKind:'measurement',eventState:'occurred',statementKind:'family_report',detailsSchemaVersion:1,occurredAt:{originalExpression:'今天',precision:'day',timezone:'Asia/Shanghai'},details:{measurements:[{type:'body_weight',value:64,unit:'kg'}]}}},
    {proposalKey:'profile',action:'memory.propose',actionVersion:1,sourceRefs:[request.currentMessageRef!],payload:{relatedMemberRefs:[ref],memoryKind:'profile',contentSchemaVersion:1,content:{dietPreference:'清淡'},sensitivity:'ordinary'}}
   ]};
  }
  expect(request.priorReceipts.every(r=>r.status==='succeeded')).toBe(true);
  if(failure)throw new Error('fictional model failure');
  return {protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',dietWriteStatus:'not_requested',message:{text:original,evidenceRefs:[],receiptRefs:request.priorReceipts.map(r=>r.receiptRef)}};
 }}});
 expect(await coordinator.execute(f.household.id,sent.run.id)).toEqual({status:'completed'});
 expect(await coordinator.execute(f.household.id,sent.run.id)).toEqual({status:'completed'});expect(decisions).toBe(1);
 expect((await r.healthEvents.listIncludingHistory(f.household.id)).items).toEqual([expect.objectContaining({confirmationStatus:'effective',recordedByMemberId:f.operator.id})]);
 expect((await r.memoryVersions.listIncludingHistory(f.household.id)).items).toEqual([expect.objectContaining({confirmationStatus:'effective'})]);
 expect((await r.healthEventMembers.listIncludingHistory(f.household.id)).items.map(x=>x.memberId)).toEqual([f.subject.id]);
 expect((await r.memoryMembers.listIncludingHistory(f.household.id)).items.map(x=>x.memberId)).toEqual([f.subject.id]);
 expect((await r.confirmationRequests.listIncludingHistory(f.household.id)).items).toHaveLength(0);
 const saved=await database.agentRuns.load(f.household.id,sent.run.id);
 if(!failure)expect(saved.progress.finalResponse?.message.text).toBe(original);
 else expect(saved.progress.fallback_template_used).toBe(true);
 const page=await database.queries.messages({householdId:f.household.id,memberId:f.operator.id},{limit:10});
 expect(page.items.filter(m=>m.role==='assistant')).toHaveLength(1);
},20000);
