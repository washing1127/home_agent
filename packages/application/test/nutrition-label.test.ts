import {expect,test,vi} from 'vitest';
import {estimateProviderNutrition} from '../src/nutrition/provider-estimates';
import {runContext} from './support/agent';
import type {JsonValue} from '@home-health/contracts';
const context=(items:JsonValue[])=>({coverageNotes:[],groups:[{memberRef:'member-1',date:'2026-12-08',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'meal-1',isCurrent:true,intakeStatus:'reported' as const,details:{items}}]}]});
const provider=()=>vi.fn(async(_food:import('../src/nutrition/provider-estimates').FoodPortion,_key:string)=>{void _food;void _key;return {energyKcal:313,proteinGrams:8.3,fatGrams:5.1,carbohydrateGrams:58.6,assumptions:'通用食物库'};});
const macros={energyKj:1078,proteinGrams:15.6,fatGrams:1.8,carbohydrateGrams:38.2};

test('explicit legacy per-100g label wins over generic food lookup',async()=>{
 const lookup=provider();const result=await estimateProviderNutrition(runContext(),context([{name:'虚构面包',amount:100,unit:'克',...macros,note:'按用户给出的每100克营养数据'}]),lookup);
 expect(lookup).not.toHaveBeenCalled();expect(result[0]).toMatchObject({energyKcal:257.6,proteinGrams:15.6,fatGrams:1.8,carbohydrateGrams:38.2});expect(result[0]?.assumptions).toContain('用户标签');
});
test.each([
 {amount:0.2,unit:'kg',nutritionLabel:{basis:'per100g',...macros},expected:515.3},
 {amount:300,unit:'毫升',nutritionLabel:{basis:'per100ml',energyKcal:50,proteinGrams:3,fatGrams:2,carbohydrateGrams:5},expected:150},
 {amount:60,unit:'克',nutritionLabel:{basis:'perServing',servingAmount:30,servingUnit:'克',energyKcal:110,proteinGrams:20,fatGrams:1,carbohydrateGrams:3},expected:220},
 {amount:2,unit:'个',nutritionLabel:{basis:'consumed',energyKcal:180,proteinGrams:10,fatGrams:5,carbohydrateGrams:15},expected:180},
])('label basis scales explicitly: $nutritionLabel.basis',async({expected,...food})=>{
 const lookup=provider();const result=await estimateProviderNutrition(runContext(),context([{name:'虚构食物',...food}]),lookup);
 expect(lookup).not.toHaveBeenCalled();expect(result[0]?.energyKcal).toBe(expected);
});
test('partial label preserves known fields, missing nutrients stay null',async()=>{
 const lookup=provider();const result=await estimateProviderNutrition(runContext(),context([{name:'虚构粉',amount:30,unit:'克',nutritionLabel:{basis:'consumed',proteinGrams:24}}]),lookup);
 expect(lookup).not.toHaveBeenCalled();expect(result[0]).toMatchObject({energyKcal:null,proteinGrams:24,fatGrams:null,carbohydrateGrams:null});
});
test.each([
 {name:'虚构食品',amount:100,unit:'克',...macros},
 {name:'虚构食品',amount:2,unit:'个',nutritionLabel:{basis:'per100g',...macros}},
 {name:'虚构食品',amount:30,unit:'克',nutritionLabel:{basis:'perServing',...macros}},
 {name:'虚构食品',amount:100,unit:'克',nutritionLabel:{basis:'per100g',energyKcal:-20}},
])('ambiguous or invalid labels never fall back to conflicting generic data',async(food)=>{
 const lookup=provider();const result=await estimateProviderNutrition(runContext(),context([food]),lookup);
 expect(lookup).not.toHaveBeenCalled();expect(result[0]).toMatchObject({energyKcal:null,proteinGrams:null,fatGrams:null,carbohydrateGrams:null});
});
test('label food and database food are combined with separate provenance',async()=>{
 const lookup=provider();const result=await estimateProviderNutrition(runContext(),context([{name:'虚构面包',amount:100,unit:'克',nutritionLabel:{basis:'per100g',...macros}},{name:'虚构水果',amount:100,unit:'克'}]),lookup);
 expect(lookup).toHaveBeenCalledOnce();expect(lookup.mock.calls[0]?.[0]).toMatchObject({foodName:'虚构水果'});expect(result[0]?.proteinGrams).toBe(23.9);expect(result[0]?.assumptions).toContain('用户标签');
});
test('unresolved actual intake never consumes entire label portion',async()=>{
 const lookup=provider();const result=await estimateProviderNutrition(runContext(),context([{name:'虚构面包',amount:100,unit:'克',consumedFraction:'不清楚',nutritionLabel:{basis:'per100g',...macros}}]),lookup);
 expect(result).toEqual([]);expect(lookup).not.toHaveBeenCalled();
});

test('local labels do not consume provider budget and mixed unknown food stays available for model estimation',async()=>{
 const labelled={name:'虚构面包',amount:100,unit:'克',nutritionLabel:{basis:'per100g',...macros}};
 const lookup=provider();
 expect((await estimateProviderNutrition(runContext(),context([labelled]),lookup,{maxCalls:0}))[0]?.energyKcal).toBe(257.6);
 expect(await estimateProviderNutrition(runContext(),context([labelled,{name:'虚构水果',amountText:'一根',sizeText:'中等'}]),lookup)).toEqual([]);
 expect(lookup).not.toHaveBeenCalled();
});
