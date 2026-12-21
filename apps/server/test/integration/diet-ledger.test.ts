import type {JsonValue} from '../../../../packages/contracts/src/common';
import {afterAll,beforeAll,beforeEach,expect,test} from 'vitest';
import {createDatabase,type Database} from '@home-health/infrastructure';
import {AgentRunCoordinator,createReliableMessageIngress,defaultHarnessProfile} from '@home-health/application';
import {createTestDatabase,migrateTestDatabase,resetTestDatabase,closeTestDatabase,createFictionalHousehold,createTestSession,type TestDatabaseContext} from '@home-health/test-support';
import {assembleHarnessTurn} from '../../../../packages/application/src/agent/prompt-assembler';
import {estimateProviderNutrition} from '../../../../packages/application/src/nutrition/provider-estimates';

let context:TestDatabaseContext,database:Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(()=>resetTestDatabase(context));
afterAll(async()=>{await database.close();await resetTestDatabase(context);await closeTestDatabase(context);});

const corn=(amount:number)=>({meal:'早餐',items:[{name:'玉米',amount,unit:'克'}]});
const carton={name:'虚构豆浆',amount:'一盒200ml',nutritionLabel:{basis:'per100ml',energyKj:209.2}};
const meal={meal:'早餐',items:[carton,{name:'小饼',amount:40,unit:'克'},{name:'梅子',amountText:'一颗'}]};
const base={protocol:'home-health-agent/model-turn/v1',schemaVersion:1} as const;
const values=(energyKcal:number)=>({energyKcal,proteinGrams:1,fatGrams:1,carbohydrateGrams:2,assumptions:'按虚构份量估算'});
async function setup(){
 const {household,operator,subject}=await createFictionalHousehold(database);
 const {sessionId}=await createTestSession(database,household.id,operator.id);
 await database.repositories.conversations.create(household.id,{ownerMemberId:operator.id});
 const identity={householdId:household.id,operatorMemberId:operator.id,sessionId};
 let index=0;
 return async (text:string, options:{details?:JsonValue;replacement?:JsonValue;day?:string;other?:boolean;badReceipt?:boolean;failEstimate?:boolean;stale?:boolean}={})=>{
  const day=options.day??'2026-09-12';
  const sent=await createReliableMessageIngress(database.messageStore).submit(identity,{schemaVersion:1,clientMessageKey:'fictional-diet-'+(++index),text});
  await context.query('UPDATE messages SET created_at=$1 WHERE id=$2',[day+'T03:'+String(index).padStart(2,'0')+':00Z',sent.message.id]);
  let calls=0,lookups=0;
  const prompts:unknown[]=[];
  const coordinator=new AgentRunCoordinator({store:database.agentRuns,preserveModelReply:true,harnessProfile:defaultHarnessProfile(),
   nutrition:(run,scope)=>estimateProviderNutrition(run,scope,async food=>{lookups++;return values(food.foodName==='玉米'?food.amount:80);}),
   model:{async invoke(run,request){
    calls++;
    const turn=assembleHarnessTurn(defaultHarnessProfile(),request.purpose==='decide_next_step'?'decision':'finalResponse',request);
    prompts.push(JSON.parse(turn.messages[1].content));
    const sourceRefs=[request.currentMessageRef!];
    if(request.purpose==='decide_next_step'){
     const edit=request.dietEdit;
     if(edit){
      const target={targetRef:edit.targetRef,expectedVersion:edit.expectedVersion+(options.stale?1:0)};
      const proposal={proposalKey:'edit',actionVersion:1,sourceRefs} as const;
      return {...base,kind:'action_proposals',proposals:[edit.action==='health_event.correct'
       ? {...proposal,action:edit.action,payload:{target,correctionReason:'虚构份量更正',replace:{details:options.replacement!}}}
       : {...proposal,action:edit.action,payload:{target,reason:'虚构重复记录'}}]};

     }
     if(!options.details)throw Error('核账不应依赖模型');
     const member=[...run.memberRefs].find(([,id])=>id===(options.other?subject.id:operator.id))![0];
     return {...base,kind:'action_proposals',proposals:[{proposalKey:'meal',action:'health_event.record',actionVersion:1,sourceRefs,
      payload:{relatedMemberRefs:[member],eventKind:'diet',eventState:'occurred',statementKind:'family_report',detailsSchemaVersion:1,
       occurredAt:{originalExpression:'今天',localDate:day,precision:'day',timezone:'Asia/Shanghai'},details:options.details}}]};
    }
    const receiptRefs=request.priorReceipts.map(r=>r.receiptRef);
    if(request.nutritionStage==='estimate'){
     if(options.failEstimate)throw Error('虚构估算失败');
     const missing=request.nutritionContext!.groups.flatMap(g=>g.items.filter(i=>!request.providerNutritionEstimates?.some(k=>k.eventRef===i.eventRef)));
     return {...base,kind:'final_response',dietWriteStatus:'recorded',message:{text:'虚构草稿',receiptRefs,evidenceRefs:[]},
      nutritionEstimates:missing.map(i=>({eventRef:i.eventRef,...values(20)}))};
    }
    return {...base,kind:'final_response',dietWriteStatus:'recorded',message:{text:'已记下早餐。',receiptRefs:options.badReceipt?[]:receiptRefs,evidenceRefs:[]}};
   }}});
  const result=await coordinator.execute(household.id,sent.run.id);
  const saved=await database.agentRuns.load(household.id,sent.run.id);
  expect(result,text+' '+JSON.stringify(saved.progress.attemptErrors)).toEqual({status:'completed'});
  const before=calls;
  expect(await coordinator.execute(household.id,sent.run.id)).toEqual(result);
  expect(calls).toBe(before);
  return {prompts,reply:saved.progress.finalResponse!.message.text,calls,lookups,receipts:saved.progress.receipts,progress:saved.progress};
 };
}

test('核对两天的存档，保留疑似重复项，明确撤回后重算',async()=>{
 const send=await setup();
 await send('早餐玉米90克',{day:'2026-09-11',details:corn(90)});
 await send('测试受管理成员早餐玉米72克',{details:corn(72),other:true});
 // Simulate a legacy false positive, before the scale follow-up guard.
 await send('记下了吗？',{details:corn(60)});
 const saved=await send('我早餐一盒虚构豆浆、小饼和梅子',{details:meal,badReceipt:true});
 expect(saved.progress.fallback_template_used).toBe(true);
 expect(saved.prompts).toHaveLength(4);
 expect(saved.prompts[1]).toMatchObject({purpose:'estimate_nutrition',nutritionContext:{groups:[{items:[
  {eventRef:expect.stringMatching(/^part-/),details:{items:[{name:'梅子'}]}}
 ]}]}});
 for (const prompt of saved.prompts.slice(2)) {
  expect(prompt).toMatchObject({outputReferences:{receiptRefs:[saved.receipts[0]!.receiptRef]},
   nutritionSummary:{groups:[{daily:{nutrients:{energyKcal:{value:260}}}}]}});
 }
 expect(saved.reply).toContain('260 千卡');
 expect(saved.lookups).toBe(1);
 expect(saved.reply).toContain('可能多记');
 expect(saved.reply).toContain('100 千卡（包装标签）');
 for(const query of ['今天早餐多少千卡？','怎么会这么多？','再核对一下日期','所以今天总共多少了','上面的数怎么算出来的？']){
  const check=await send(query);
  expect(check).toMatchObject({calls:0,lookups:0,receipts:[]});
  expect(check.reply).toContain('260 千卡');
  expect(check.reply).toContain('可能多记');
  expect(check.reply).toContain('其余已估部分约 200 千卡');
  expect(check.reply).not.toContain('玉米72');
  if(query.includes('日期')) {
   expect(check.reply).toContain('来源消息 2026-09-11');
   expect(check.reply).toContain('来源消息 2026-09-12');
  } else expect(check.reply).not.toContain('玉米90');
 }
 const challenge=await send('今天小饼再加梅子，这么多才15大卡？');
 expect(challenge.reply).toContain('80 千卡（食物库）');
 expect(challenge.calls).toBe(0);
 const comparison=await send('昨天和今天热量分别多少？');
 expect(comparison.reply).toMatch(/2026-09-11[\s\S]*90 千卡[\s\S]*2026-09-12[\s\S]*260 千卡/);
 expect(comparison.reply).toContain('100 千卡（包装标签）');
 expect(comparison.reply).toContain('80 千卡（食物库）');
 expect(comparison.reply).toContain('20 千卡（模型粗估）');
 for(const query of ['撤回今天早餐','不要撤回今天早餐','撤回今天的面包早餐','删除今天早餐里的小饼','如果撤回今天那条玉米早餐呢？']){
  expect(await send(query)).toMatchObject({receipts:[],calls:0});
 }
 expect((await send('撤回今天那条玉米早餐',{stale:true})).receipts).toHaveLength(0);
 const removed=await send('撤回今天那条玉米早餐');
 expect(removed.prompts[0]).toMatchObject({dietEdit:{expectedVersion:1,action:'health_event.retract'},
  availableActions:[{name:'health_event.retract'}],availableTools:[]});
 expect(removed.reply).toContain('已撤回');
 expect(removed.reply).toContain('200 千卡');
 expect(removed.reply).not.toContain('玉米');
 expect((await send('今天热量多少？')).reply).not.toContain('玉米');
 expect((await send('撤回今天那条虚构豆浆早餐')).reply).toContain('没有有效饮食记录');
},70000);

test('更正只改用户指定的一份，重新估算后可复查',async()=>{
 const send=await setup();
 await send('早餐玉米80克',{details:corn(80)});
 const command='把今天早餐玉米改成120克';
 for(const replacement of [corn(130),{...corn(120),note:'模型擅自新增'}]){
  expect((await send(command,{replacement})).receipts).toHaveLength(0);
 }
 const changed=await send(command,{replacement:corn(120)});
 expect(changed.reply).toContain('已更正');
 expect(changed.reply).toContain('120 千卡');
 const after=await send('今天早餐多少热量？');
 expect(after.reply).toContain('120 千卡');
 expect(after.reply).not.toContain('80 千卡');
 expect(after.lookups).toBe(0);
},20000);

test('估算失败仍能复查标签和食物库的已知部分',async()=>{
 const send=await setup();
 const saved=await send('早餐虚构豆浆、小饼和梅子',{details:meal,failEstimate:true});
 expect(saved.reply).toContain('已估部分合计约 180 千卡');
 const after=await send('今天早餐热量明细');
 expect(after.reply).toContain('梅子一颗，热量未知');
 expect(after.lookups).toBe(0);
},20000);
