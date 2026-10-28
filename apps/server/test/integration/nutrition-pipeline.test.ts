import {afterAll,beforeAll,beforeEach,expect,test} from 'vitest';
import {createDatabase,type Database} from '@home-health/infrastructure';
import {AgentRunCoordinator,createReliableMessageIngress,defaultHarnessProfile} from '@home-health/application';
import {createTestDatabase,migrateTestDatabase,resetTestDatabase,closeTestDatabase,createFictionalHousehold,type TestDatabaseContext} from '@home-health/test-support';
let context:TestDatabaseContext,database:Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(()=>resetTestDatabase(context));
afterAll(async()=>{await database.close();await resetTestDatabase(context);await closeTestDatabase(context);});
test.each(['model','boohee','boohee-final-failure'] as const)('real persisted %s meal pipeline snapshots provenance and does not duplicate on replay',async(mode)=>{
 const {household,operator}=await createFictionalHousehold(database),r=database.repositories;
 const device=await r.devices.create(household.id,{memberId:operator.id,displayName:'虚构设备',status:'active'});
 const session=await r.deviceSessions.create(household.id,{deviceId:device.id,memberId:operator.id,credentialHash:'fictional',expiresAt:new Date('2099-01-01')});
 await r.conversations.create(household.id,{ownerMemberId:operator.id});
 const identity={householdId:household.id,operatorMemberId:operator.id,sessionId:session.id};
 for(let meal=1;meal<=2;meal++){
  const sent=await createReliableMessageIngress(database.messageStore).submit(identity,{schemaVersion:1,clientMessageKey:'fictional-meal-'+meal,text:'今天吃了虚构米饭一碗'});
  await context.query('UPDATE messages SET created_at=$1 WHERE id=$2',['2026-10-27T03:00:00Z',sent.message.id]);
  let nutritionCalls=0;
  const nutrition=async(_run:unknown,scope:import('../../../../packages/application/src/health-insights/daily-diet-context').DailyDietContext)=>{nutritionCalls++;return scope.groups.flatMap(group=>group.items.map(item=>({eventRef:item.eventRef,energyKcal:200,proteinGrams:5,carbohydrateGrams:40,fatGrams:2,assumptions:'虚构薄荷估计份量'})));};
  const coordinator=new AgentRunCoordinator({...(mode!=='model'?{nutrition}:{}),store:database.agentRuns,now:()=>new Date('2026-10-27T05:00:00Z'),harnessProfile:defaultHarnessProfile(),model:{async invoke(_run,request){
   expect(request.timeContext).toEqual({messageCreatedAt:'2026-10-27T03:00:00.000Z',timezone:'Asia/Shanghai',localDate:'2026-10-27'});
   if(request.purpose==='decide_next_step')return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[{proposalKey:'meal',action:'health_event.record',actionVersion:1,sourceRefs:[request.currentMessageRef!],payload:{relatedMemberRefs:[request.identity!.operatorMemberRef],eventKind:'diet',eventState:'occurred',statementKind:'family_report',detailsSchemaVersion:1,occurredAt:{originalExpression:'今天午餐',start:'2026-10-27T04:00:00Z',precision:'instant',timezone:'Asia/Shanghai'},details:meal===1?{meal:'午餐',food:'虚构米饭',amount:'一碗'}:{meal:'午餐',items:[{food:'虚构米饭',amount:'一碗'}]}}}]};
   expect(request.nutritionContext?.groups[0]?.items).toHaveLength(meal);
   if(mode!=='model')expect(request.providerNutritionEstimates).toHaveLength(meal);
   if(mode==='boohee-final-failure')throw new Error('fictional final model failure');
   return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',nutritionAdvice:'提醒一下：这餐蔬菜较少，下一餐可以搭配一些蔬菜。',nutritionEstimates:request.nutritionContext!.groups[0]!.items.map(item=>({eventRef:item.eventRef,energyKcal:mode==='model'?200:999,proteinGrams:5,carbohydrateGrams:40,fatGrams:2,assumptions:'虚构测试份量'})),message:{text:'虚构记录结果',receiptRefs:request.priorReceipts.map(receipt=>receipt.receiptRef),evidenceRefs:[]}};
  }}});
  expect(await coordinator.execute(household.id,sent.run.id)).toEqual({status:'completed'});
  expect(await coordinator.execute(household.id,sent.run.id)).toEqual({status:'completed'});
  const saved=await database.agentRuns.load(household.id,sent.run.id);
  expect(saved.progress.finalResponse?.message.text).toContain('热量约200千卡');
  expect(saved.progress.finalResponse?.message.text).toContain('今日累计热量约'+200*meal+'千卡');
  expect(saved.progress.nutritionContext?.groups[0]?.items).toHaveLength(meal);
  expect(saved.progress.finalResponse?.message.text).toMatch(/^已记录：\n2026-10-27，午餐，虚构米饭一碗；/);
  expect(saved.progress.finalResponse?.message.text).not.toContain('食物：');
  if(mode!=='boohee-final-failure')expect(saved.progress.finalResponse?.message.text).toContain('\n\n提醒一下：这餐蔬菜较少');
  if(mode!=='model'){
   expect(nutritionCalls).toBe(1);
   expect(saved.progress.providerNutritionEstimates).toHaveLength(meal);
   expect(saved.progress.finalResponse?.message.text).toContain('薄荷参考值');
   expect(saved.progress.finalResponse?.message.text).not.toContain('999');
  }
  expect((await r.healthEvents.listIncludingHistory(household.id)).items).toHaveLength(meal);
 }
},20000);
