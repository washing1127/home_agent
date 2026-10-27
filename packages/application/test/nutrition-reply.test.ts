import {expect,test} from 'vitest';
import {renderNutritionReply} from '../src/nutrition/reply';
const context={groups:[{memberRef:'member-1',date:'2026-10-27',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'meal-a',isCurrent:false,details:{}},{eventRef:'meal-b',isCurrent:true,details:{}}]}]};
const a={eventRef:'meal-a',energyKcal:300,proteinGrams:20,carbohydrateGrams:30,fatGrams:10,assumptions:'虚构份量'};
const b={...a,eventRef:'meal-b',energyKcal:200,proteinGrams:10,carbohydrateGrams:20,fatGrams:8};
test('meal estimates are summed by the server and current meal is separate',()=>{
 const text=renderNutritionReply(context,[a,b],[{memberRef:'member-1',label:'甲'}]);
 expect(text).toContain('本次饮食：热量约 200 千卡');
 expect(text).toContain('当天已记录饮食累计：热量约 500 千卡');
 expect(text).toContain('蛋白质约 30 克');expect(text).toContain('模型粗估');
});
test('missing estimates never become a zero total',()=>{
 const text=renderNutritionReply(context,[b],[]);
 expect(text).toContain('累计不完整');expect(text).toContain('完整估算 1/2 条');
 expect(text).not.toContain('当天已记录饮食累计：');
});
test('duplicate, foreign, negative and unreasonable estimates are rejected',()=>{
 for(const values of [[a,a,b],[a,b,{...a,eventRef:'foreign'}],[a,{...b,energyKcal:-1}],[a,{...b,proteinGrams:100000}]]){
  expect(renderNutritionReply(context,values,[])).toContain('估算暂不可用');
 }
});
test('null nutrient stays unknown and member groups never share totals',()=>{
 const data={groups:[context.groups[0]!,{...context.groups[0]!,memberRef:'member-2',items:[{eventRef:'meal-c',isCurrent:true,details:{}}]}]};
 const text=renderNutritionReply(data,[a,{...b,fatGrams:null},{...b,eventRef:'meal-c',energyKcal:100}],[]);
 expect(text).toContain('脂肪暂缺');expect(text).toContain('热量约 100 千卡');expect(text).not.toContain('热量约 600');
});
test('unknown date and unavailable context do not claim daily coverage',()=>{
 expect(renderNutritionReply({groups:[{...context.groups[0]!,date:null,complete:false}]},[a,b],[])).toContain('日期不明确');
 expect(renderNutritionReply(undefined,[],[])).toContain('营养估算暂不可用');
});
test('unknown personal intake cannot acquire model-invented quantities',()=>{
 const unknown={groups:[{...context.groups[0]!,items:[{eventRef:'meal-b',isCurrent:true,intakeStatus:'unknown' as const}]}]};
 expect(renderNutritionReply(unknown,[b],[])).toContain('估算暂不可用');
});

test('trusted provider estimates override model numbers and source labels are server owned',()=>{
 const text=renderNutritionReply(context,[a,{...b,energyKcal:999}],[],{providerEstimates:[b]});
 expect(text).toContain('本次饮食：热量约 200 千卡');
 expect(text).toContain('薄荷食物数据与模型粗估混合');
 expect(text).not.toContain('999');
});
test('provider estimates survive missing model output and all-provider totals are labelled',()=>{
 const text=renderNutritionReply(context,undefined,[],{providerEstimates:[a,b]});
 expect(text).toContain('薄荷食物数据（份量估算）');
 expect(text).toContain('热量约 500 千卡');
});

test('invalid model references cannot suppress independently valid provider estimates',()=>{
 const providerEstimates=[{...a,energyKcal:100},{...b,energyKcal:200}];
 for(const invalid of [[a,a,b],[{...a,eventRef:'foreign'}]]){
  const text=renderNutritionReply(context,invalid,[],{providerEstimates});
  expect(text).toContain('当天已记录饮食累计：热量约 300 千卡');
  expect(text).toContain('薄荷食物数据');
  expect(text).not.toContain('暂不可用');
 }
});
