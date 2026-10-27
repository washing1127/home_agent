import {expect,test} from 'vitest';
import {renderNutritionReply,renderNutritionReplyResult} from '../src/nutrition/reply';
const context={groups:[{memberRef:'member-1',date:'2026-10-27',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'meal-a',isCurrent:false,details:{}},{eventRef:'meal-b',isCurrent:true,details:{}}]}]};
const a={eventRef:'meal-a',energyKcal:300,proteinGrams:20,carbohydrateGrams:30,fatGrams:10,assumptions:'虚构份量'};
const b={...a,eventRef:'meal-b',energyKcal:200,proteinGrams:10,carbohydrateGrams:20,fatGrams:8};
test('meal estimates are summed by the server and current meal is separate',()=>{
 const text=renderNutritionReply(context,[a,b],[{memberRef:'member-1',label:'甲'}]);
 expect(text).toContain('热量约200千卡');
 expect(text).toContain('2026-10-27累计热量约500千卡');
 expect(text).toContain('蛋白质约30克');expect(text).toContain('模型估算');
});
test('missing estimates never become a zero total',()=>{
 const text=renderNutritionReply(context,[b],[]);
 expect(text).toContain('已估算合计');expect(text).toContain('部分记录尚未完整估算');expect(text).not.toContain('1/2');
 expect(text).not.toContain('今日累计');
});
test('duplicate, foreign, negative and unreasonable estimates are rejected',()=>{
 for(const values of [[a,a,b],[a,b,{...a,eventRef:'foreign'}],[a,{...b,energyKcal:-1}],[a,{...b,proteinGrams:100000}]]){
  expect(renderNutritionReply(context,values,[])).toContain('估算暂不可用');
 }
});
test('null nutrient stays unknown and member groups never share totals',()=>{
 const data={groups:[context.groups[0]!,{...context.groups[0]!,memberRef:'member-2',items:[{eventRef:'meal-c',isCurrent:true,details:{}}]}]};
 const text=renderNutritionReply(data,[a,{...b,fatGrams:null},{...b,eventRef:'meal-c',energyKcal:100}],[]);
 expect(text).toContain('脂肪暂缺');expect(text).toContain('热量约100千卡');expect(text).not.toContain('热量约600');
});
test('unknown date and unavailable context do not claim daily coverage',()=>{
 expect(renderNutritionReply({groups:[{...context.groups[0]!,date:null,complete:false}]},[a,b],[])).toContain('日期待补充');
 expect(renderNutritionReply(undefined,[],[])).toContain('营养估算暂不可用');
});
test('unknown personal intake cannot acquire model-invented quantities',()=>{
 const unknown={groups:[{...context.groups[0]!,items:[{eventRef:'meal-b',isCurrent:true,intakeStatus:'unknown' as const}]}]};
 expect(renderNutritionReply(unknown,[b],[])).toContain('估算暂不可用');
});

test('trusted provider estimates override model numbers and source labels are server owned',()=>{
 const text=renderNutritionReply(context,[a,{...b,energyKcal:999}],[],{providerEstimates:[b]});
 expect(text).toContain('热量约200千卡');
 expect(text).toContain('含模型估算');
 expect(text).not.toContain('999');
});
test('provider estimates survive missing model output and all-provider totals are labelled',()=>{
 const text=renderNutritionReply(context,undefined,[],{providerEstimates:[a,b]});
 expect(text).toContain('薄荷参考值');
 expect(text).toContain('热量约500千卡');
});

test('invalid model references cannot suppress independently valid provider estimates',()=>{
 const providerEstimates=[{...a,energyKcal:100},{...b,energyKcal:200}];
 for(const invalid of [[a,a,b],[{...a,eventRef:'foreign'}]]){
  const text=renderNutritionReply(context,invalid,[],{providerEstimates});
  expect(text).toContain('2026-10-27累计热量约300千卡');
  expect(text).toContain('薄荷参考值');
  expect(text).not.toContain('暂不可用');
 }
});

const now=new Date('2026-10-27T03:00:00Z');
test('compact self report uses persisted food portions and no field names or assumptions',()=>{
 const data={groups:[{...context.groups[0]!,items:[{eventRef:'meal-b',isCurrent:true,details:{meal:'早餐',foods:[{name:'包子',amount:3,unit:'个'},{name:'粥',portion:'1碗'}]}}]}]};
 const text=renderNutritionReply(data,[b],[{memberRef:'member-1',label:'甲'}],{operatorMemberRef:'member-1',now});
 expect(text).toBe('已记录：\n2026-10-27，早餐，包子3个，粥1碗；\n热量约200千卡，蛋白质约10克，碳水约20克，脂肪约8克（模型估算）；\n今日累计热量约200千卡，蛋白质约10克，碳水约20克，脂肪约8克；');
});
test.each([1,2,4])('actual %i meals are summed without a fixed meal count',count=>{
 const items=Array.from({length:count},(_,i)=>({eventRef:`meal-${i}`,isCurrent:i===count-1,details:{food:'米饭',amount:1,unit:'碗'}}));
 const text=renderNutritionReply({groups:[{...context.groups[0]!,items}]},items.map(item=>({...b,eventRef:item.eventRef})),[],{now});
 expect(text).toContain(`今日累计热量约${count*200}千卡`);expect(text).not.toMatch(/完整估算|条饮食|漏餐/);
});
test('all current foods survive, members and historical dates stay distinct, zero is real',()=>{
 const data={groups:[{...context.groups[0]!,items:[{eventRef:'meal-a',isCurrent:true,details:{meal:'早餐',food:'水',amount:1,unit:'杯'}},{eventRef:'meal-b',isCurrent:true,details:{meal:'午餐',food:'粥',quantity:{value:2,unit:'碗'}}}]},{...context.groups[0]!,memberRef:'child',date:'2026-10-26',items:[{eventRef:'child-meal',isCurrent:true,details:{food:'苹果'}}]}]};
 const zero={...a,energyKcal:0,proteinGrams:0,carbohydrateGrams:0,fatGrams:0};
 const text=renderNutritionReply(data,[zero,b,{...zero,eventRef:'child-meal'}],[{memberRef:'member-1',label:'甲'},{memberRef:'child',label:'孩子'}],{operatorMemberRef:'member-1',now});
 expect(text).toContain('甲');expect(text).toContain('早餐，水1杯');expect(text).toContain('午餐，粥2碗');expect(text).toContain('孩子');expect(text).toContain('2026-10-26累计热量约0千卡');expect(text).not.toContain('苹果1');
});
test('timezone determines today and unknown date never totals',()=>{
 expect(renderNutritionReply(context,[a,b],[],{now:new Date('2026-10-26T16:10:00Z')})).toContain('今日累计');
 const text=renderNutritionReply({groups:[{...context.groups[0]!,date:null}]},[a,b],[],{now});
 expect(text).toContain('日期待补充');expect(text).not.toContain('累计');
});
test('partial nutrients sum only known values and unread history is never complete',()=>{
 const text=renderNutritionReply({groups:[{...context.groups[0]!,complete:false,coverageNotes:['内部诊断不展示']}]},[a,{...b,fatGrams:null}],[],{now});
 expect(text).toContain('已估算合计热量约500千卡');expect(text).toContain('脂肪约10克');expect(text).toContain('部分记录尚未完整估算');expect(text).not.toContain('内部诊断');expect(text).not.toContain('今日累计');
});

test('record-display flag is independent of nutrient coverage and rejects hidden current records',()=>{
 const data={groups:[{...context.groups[0]!,items:[{eventRef:'meal-b',isCurrent:true,details:{food:'粥',amount:1,unit:'碗'}}]}]};
 expect(renderNutritionReplyResult(data,[],[]).includesAllCurrentRecords).toBe(true);
 expect(renderNutritionReplyResult(data,[{...b,eventRef:'foreign'}],[]).includesAllCurrentRecords).toBe(false);
 expect(renderNutritionReplyResult(context,[a,b],[]).includesAllCurrentRecords).toBe(false);
 const missingFood={groups:[{...data.groups[0]!,items:[{eventRef:'meal-b',isCurrent:true,details:{foods:[{name:'粥'},{}]}}]}]};
 expect(renderNutritionReplyResult(missingFood,[b],[]).includesAllCurrentRecords).toBe(false);
 const huge={groups:Array.from({length:100},()=>data.groups[0]!)};
 expect(renderNutritionReplyResult(huge,[b],[]).includesAllCurrentRecords).toBe(false);
 expect(renderNutritionReplyResult(undefined,[],[]).includesAllCurrentRecords).toBe(false);
 expect(renderNutritionReplyResult(data,[],[]).text).toBe(renderNutritionReply(data,[],[]));
});
