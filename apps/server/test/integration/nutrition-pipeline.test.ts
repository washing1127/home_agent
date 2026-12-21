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
   return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',dietWriteStatus:'recorded',nutritionAdvice:'提醒一下：这餐蔬菜较少，下一餐可以搭配一些蔬菜。',nutritionEstimates:request.nutritionContext!.groups[0]!.items.map(item=>({eventRef:item.eventRef,energyKcal:mode==='model'?200:999,proteinGrams:5,carbohydrateGrams:40,fatGrams:2,assumptions:'虚构测试份量'})),message:{text:'虚构记录结果',receiptRefs:request.priorReceipts.map(receipt=>receipt.receiptRef),evidenceRefs:[]}};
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

test('自然回复流程：标签早餐、照片午餐、加餐和标签面包按同日账本累计，重放不重复写入',async()=>{
 const {estimateProviderNutrition}=await import('../../../../packages/application/src/nutrition/provider-estimates');
 const {household,operator}=await createFictionalHousehold(database),r=database.repositories;
 const device=await r.devices.create(household.id,{memberId:operator.id,displayName:'虚构饮食验收设备',status:'active'});
 const session=await r.deviceSessions.create(household.id,{deviceId:device.id,memberId:operator.id,credentialHash:'fictional-diet-flow',expiresAt:new Date('2099-01-01')});
 await r.conversations.create(household.id,{ownerMemberId:operator.id});
 const identity={householdId:household.id,operatorMemberId:operator.id,sessionId:session.id};
 const cases=[
  {text:'早餐200克虚构谷物，标签每100克800kJ、蛋白8、脂肪3、碳水30',details:{meal:'早餐',items:[{name:'虚构谷物',amount:200,unit:'克',nutritionLabel:{basis:'per100g',energyKj:800,proteinGrams:8,fatGrams:3,carbohydrateGrams:30}}]},expected:382.4},
  {text:'刚才说的米饭和豆腐就是我的午餐，份量按一小碗估算',details:{meal:'午餐',items:[{name:'米饭',amountText:'一小碗'},{name:'豆腐',sizeText:'一份'}]},expected:932.4},
  {text:'下午加餐30克虚构蛋白粉和一根中等香蕉',details:{meal:'加餐',items:[{name:'虚构蛋白粉',amount:30,unit:'克'},{name:'香蕉',amountText:'一根',sizeText:'中等'}]},expected:1147.4},
  {text:'再加100克虚构面包，标签每100克1100kJ、蛋白17、脂肪2、碳水40',details:{meal:'加餐',items:[{name:'虚构面包',amount:100,unit:'克',nutritionLabel:{basis:'per100g',energyKj:1100,proteinGrams:17,fatGrams:2,carbohydrateGrams:40}}]},expected:1410.3},
 ];
 let calls=0;
 for(const [index,item] of cases.entries()){
  const sent=await createReliableMessageIngress(database.messageStore).submit(identity,{schemaVersion:1,clientMessageKey:'diet-loop-'+index,text:item.text});
  await context.query('UPDATE messages SET created_at=$1 WHERE id=$2',['2026-12-06T05:00:00Z',sent.message.id]);
  const coordinator=new AgentRunCoordinator({store:database.agentRuns,preserveModelReply:true,harnessProfile:defaultHarnessProfile(),nutrition:(run,scope)=>estimateProviderNutrition(run,scope,async()=>undefined),model:{async invoke(_run,request){
   calls++;
   if(request.purpose==='decide_next_step')return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[{proposalKey:'meal',action:'health_event.record',actionVersion:1,sourceRefs:[request.currentMessageRef!],payload:{relatedMemberRefs:[request.identity!.operatorMemberRef],eventKind:'diet',eventState:'occurred',statementKind:'self_report',detailsSchemaVersion:1,occurredAt:{originalExpression:'今天',localDate:'2026-12-06',precision:'day',timezone:'Asia/Shanghai'},details:JSON.parse(JSON.stringify(item.details))}}]};
   const receipts=request.priorReceipts.map(value=>value.receiptRef);
   if(request.nutritionStage==='estimate')return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',dietWriteStatus:'recorded',message:{text:'内部估算草稿',receiptRefs:receipts,evidenceRefs:[]},nutritionEstimates:request.nutritionContext!.groups.flatMap(group=>group.items.filter(value=>!request.providerNutritionEstimates?.some(known=>known.eventRef===value.eventRef)).map(value=>({eventRef:value.eventRef,energyKcal:JSON.stringify(value.details).includes('豆腐')?350:JSON.stringify(value.details).includes('米饭')?200:JSON.stringify(value.details).includes('蛋白粉')?115:100,proteinGrams:10,fatGrams:3,carbohydrateGrams:10,assumptions:'虚构份量估算，非实测克重'})))};
   if (index === 1 || index === 2) {
    const current=request.nutritionContext!.groups[0]!.items.find(i=>i.isCurrent)!;
    expect(request.nutritionSummary!.groups[0]!.estimates.find(e=>e.eventRef===current.eventRef)?.foodItems?.map(f=>f.energyKcal)).toEqual(index===1?[200,350]:[115,100]);
   }
   expect(request.nutritionSummary!.groups[0]!.daily!.nutrients.energyKcal.value).toBe(item.expected);
   return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',dietWriteStatus:'recorded',message:{text:`今天已记录的摄入约${item.expected}千卡。`,receiptRefs:receipts,evidenceRefs:[]}};
  }}});
  const outcome=await coordinator.execute(household.id,sent.run.id);
  expect(outcome,JSON.stringify((await database.agentRuns.load(household.id,sent.run.id)).progress)).toEqual({status:'completed'});
  const before=calls;expect(await coordinator.execute(household.id,sent.run.id)).toEqual({status:'completed'});expect(calls).toBe(before);
  const saved=await database.agentRuns.load(household.id,sent.run.id);
  expect(saved.progress.fallback_template_used).not.toBe(true);
  expect(saved.progress.finalResponse!.message.text).toBe(`今天已记录的摄入约${item.expected}千卡。`);
  expect((await r.healthEvents.listIncludingHistory(household.id)).items).toHaveLength(index+1);
 }
},20000);
