import {expect,test} from 'vitest';
import {foodPortions,estimateProviderNutrition} from '../src/nutrition/provider-estimates';
import {runContext} from './support/agent';
const context={coverageNotes:[],groups:[{memberRef:'child',date:'2026-10-27',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'diet-1',isCurrent:true,intakeStatus:'reported' as const,details:{foods:[{name:'虚构米饭',value:100,unit:'克'},{name:'虚构青菜',amount:'半碗'}],memberName:'不应发给供应商',diagnosis:'不应发送'}}]}]};
const value={energyKcal:100,proteinGrams:4,carbohydrateGrams:20,fatGrams:1,assumptions:'按薄荷识别食物估重换算'};
test('only food names and portions cross the nutrition provider boundary',()=>{
 expect(foodPortions(context.groups[0]!.items[0]!.details)).toEqual([{foodName:'虚构米饭',amount:100,unit:'克'},{foodName:'虚构青菜',amount:0.5,unit:'碗'}]);
 expect(foodPortions({notes:'包含私人健康信息'})).toEqual([]);
});
test('per-food results are summed once per meal and calls are bounded',async()=>{
 const inputs:import('../src/nutrition/provider-estimates').FoodPortion[]=[];
 const estimates=await estimateProviderNutrition(runContext(),context,async text=>{inputs.push(text);return value;});
 expect(inputs).toEqual([{foodName:'虚构米饭',amount:100,unit:'克'},{foodName:'虚构青菜',amount:0.5,unit:'碗'}]);
 expect(estimates[0]).toMatchObject({eventRef:'diet-1',energyKcal:200,proteinGrams:8});
});
test('partial API failure or exhausted budget cannot produce a partial meal labelled complete',async()=>{
 expect(await estimateProviderNutrition(runContext(),context,async text=>text.foodName.includes('青菜')?undefined:value)).toEqual([]);
 expect(await estimateProviderNutrition(runContext(),context,async()=>value,{maxCalls:1})).toEqual([]);
});
test('unknown servings are not sent and missing nutrients remain null',async()=>{
 const unknown={...context,groups:[{...context.groups[0]!,items:[{...context.groups[0]!.items[0]!,intakeStatus:'unknown' as const}]}]};
 let calls=0;
 expect(await estimateProviderNutrition(runContext(),unknown,async()=>{calls++;return value;})).toEqual([]);
 expect(calls).toBe(0);
 const estimates=await estimateProviderNutrition(runContext(),context,async()=>({...value,fatGrams:null}));
 expect(estimates[0]?.fatGrams).toBeNull();
});

test('food portion parsing rejects ambiguous units instead of inventing a weight',()=>{
 expect(foodPortions({food:'米饭',amount:'半碗'})).toEqual([{foodName:'米饭',amount:0.5,unit:'碗'}]);
 expect(foodPortions({food:'米饭',quantity:{value:0.5,unit:'kg'}})).toEqual([{foodName:'米饭',amount:0.5,unit:'kg'}]);
 expect(foodPortions({food:'米饭',amount:'一些'})).toEqual([]);
 expect(foodPortions({food:'米饭',amount:100})).toEqual([]);
});

test('unresolved actual-intake qualifiers cannot use the whole serving as the consumed amount',()=>{
 expect(foodPortions({food:'包子',amount:3,unit:'个',consumedFraction:0.5})).toEqual([]);
 expect(foodPortions({foods:[{name:'包子',amount:3,unit:'个',actualIntake:'半个'}]})).toEqual([]);
});

test('nested and Chinese actual intake qualifiers remain unresolved',()=>{
 for(const value of [{food:'包子',amount:{value:3,unit:'个',consumedFraction:0.5}},{food:'包子',amount:3,unit:'个',实际摄入:'一半'}]){expect(foodPortions(value)).toEqual([]);}
});

test('provider reads the same list and Chinese portion aliases as compact receipts',()=>{
 for(const key of ['items','foods','食物'])expect(foodPortions({[key]:[{food:'虚构米饭',amount:2,unit:'碗'},{名称:'虚构配菜',份量:80,单位:'克'}]})).toEqual([{foodName:'虚构米饭',amount:2,unit:'碗'},{foodName:'虚构配菜',amount:80,unit:'克'}]);
});

test('explicit estimated grams can use catalog data but remain labelled as estimated portions',async()=>{
 const details={items:[{name:'米饭',amount:'一小满碗',estimatedGrams:150},{name:'鱼',amount:80,unit:'克',estimate:true}]};
 expect(foodPortions(details)).toEqual([{foodName:'米饭',amount:150,unit:'克',estimated:true},{foodName:'鱼',amount:80,unit:'克',estimated:true}]);
 const scope={...context,groups:[{...context.groups[0]!,items:[{...context.groups[0]!.items[0]!,details}]}]};
 const result=await estimateProviderNutrition(runContext(),scope,async()=>value);
 expect(result).toHaveLength(1);expect(result[0]!.assumptions).toContain('份量为估算');
 expect(foodPortions({food:'米饭',amount:100,unit:'克',estimatedGrams:150})).toEqual([{foodName:'米饭',amount:100,unit:'克'}]);
 expect(foodPortions({food:'米饭',estimatedGrams:-10})).toEqual([]);
});
