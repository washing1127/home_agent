import {dietFoodItems,dietFoodName,dietFoodAmount,dietFoodUnit} from './food-fields';
import {readLabelNutrition} from './label-nutrition';
import {hasUnresolvedIntake} from './intake-qualifiers';
import {Type,type Static} from '@sinclair/typebox';
import {StrictObject,parseOrThrow,type JsonValue} from '../../../contracts/src/common';
import {NutritionEstimateSchema,type NutritionEstimate} from '../../../contracts/src/nutrition';
import type {DailyDietContext} from '../health-insights/daily-diet-context';
import type {TrustedRunContext} from '../agent/types';
import type {ProviderRouter} from '../providers/router';
import type {ProviderAttemptContext,ProviderResult} from '../providers/types';

export const MealNutrientsSchema=Type.Omit(NutritionEstimateSchema,['eventRef','foodItems']);
type Nutrients=Static<typeof MealNutrientsSchema>;
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
export type FoodPortion={foodName:string;amount:number;unit:string;estimated?:boolean};
function portion(value:unknown,unit?:unknown):{amount:number;unit:string}|undefined{
 if(typeof value==='number'&&Number.isFinite(value)&&value>0&&typeof unit==='string'&&unit.trim()&&unit.length<=20&&!/些|少许|适量|左右|大约|不详|未知/u.test(unit))return{amount:value,unit:unit.trim()};
 if(typeof value==='string'&&value.trim()&&value.length<=80){
  const text=value.replace(/\s+/gu,'');
  const match=/^(\d+(?:\.\d+)?|半|一|二|两|三|四|五|六|七|八|九|十)([^0-9.]*)$/u.exec(text);
  if(!match)return undefined;
  const chinese:Record<string,number>={半:0.5,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
  return portion(chinese[match[1]!]??Number(match[1]),match[2]||unit);
 }
 const item=value===undefined?undefined:object(value);
 return item?portion(item.value??item.amount??item.quantity,item.unit):undefined;
}
/** Only food and reported portion fields cross the public food-database boundary. */
export function foodPortions(details:JsonValue):FoodPortion[]{
 const root=object(details);if(!root||hasUnresolvedIntake(root))return[];
 const items=dietFoodItems(root);
 if(!items.length||items.length>16)return[];
 const result:FoodPortion[]=[];
 for(const raw of items){
  const item=object(raw);if(!item||hasUnresolvedIntake(item))return[];
  const name=dietFoodName(item);
  const reported=portion(dietFoodAmount(item),dietFoodUnit(item));
  const estimatedGrams=typeof item.estimatedGrams==='number'&&Number.isFinite(item.estimatedGrams)&&item.estimatedGrams>0&&item.estimatedGrams<=100_000?item.estimatedGrams:undefined;
  const reportedMass=reported&&['g','kg','克','千克','公斤'].includes(reported.unit);
  const inferred=!reportedMass&&estimatedGrams!==undefined;
  const amount=inferred?{amount:estimatedGrams,unit:'克'}:reported;
  if(typeof name!=='string'||!name.trim()||name.trim().length>30||!amount)return[];
  result.push({foodName:name.trim(),...amount,...(inferred||item.estimate===true?{estimated:true}:{})});
 }
 return result;
}
export async function estimateProviderNutrition(run:TrustedRunContext,context:DailyDietContext,invoke:(food:FoodPortion,key:string)=>Promise<Nutrients|undefined>,options:{maxCalls?:number}={}):Promise<NutritionEstimate[]>{
 let remaining=options.maxCalls??8;
 const items=[...new Map(context.groups.flatMap(group=>group.items).map(item=>[item.eventRef,item])).values()].sort((a,b)=>Number(b.isCurrent)-Number(a.isCurrent));
 const rows:{eventRef:string;values:(Nutrients|undefined)[]}[]=[];
 const jobs:Array<()=>Promise<void>>=[];
 for(const item of items){
  if(run.signal.aborted)break;
  if(item.intakeStatus!=='reported')continue;
  const root=object(item.details);if(!root||hasUnresolvedIntake(root))continue;
  const foods=dietFoodItems(root);if(!foods.length||foods.length>16)continue;
  const prepared=foods.map(food=>({label:readLabelNutrition(food),portion:foodPortions(food as JsonValue)[0]}));
  // Labels are local facts, not lookup hints; only unlabelled foods consume API budget.
  const needed=prepared.filter(food=>!food.label).length;
  if(needed>remaining||prepared.some(food=>!food.label&&!food.portion))continue;
  remaining-=needed;
  const values=prepared.map(food=>food.label?.values);
  rows.push({eventRef:item.eventRef,values});
  prepared.forEach(({label,portion},index)=>{
   if(label||!portion)return;
   jobs.push(async()=>{
    try{
     const value=await invoke(portion,item.eventRef+':'+index);
     if(!value)return;
     const parsed=parseOrThrow(MealNutrientsSchema,value);
     values[index]=portion.estimated?{...parsed,assumptions:('份量为估算，并非用户称量；'+parsed.assumptions).slice(0,500)}:parsed;
    }catch{ /* Keep this position open for estimation. */ }
   });
  });
 }
 // Bound concurrency across all food references, including those split from a single meal.
 for(let offset=0;offset<jobs.length&&!run.signal.aborted;offset+=4){
  await Promise.all(jobs.slice(offset,offset+4).map(job=>job()));
 }
 const results:NutritionEstimate[]=[];
 for(const {eventRef,values} of rows){
  if(values.some(value=>!value))continue;
  const sum=(key:'energyKcal'|'proteinGrams'|'carbohydrateGrams'|'fatGrams')=>values.some(value=>value![key]===null)?null:Math.round(values.reduce((total,value)=>total+value![key]!,0)*10)/10;
  try{results.push(parseOrThrow(NutritionEstimateSchema,{eventRef,energyKcal:sum('energyKcal'),proteinGrams:sum('proteinGrams'),carbohydrateGrams:sum('carbohydrateGrams'),fatGrams:sum('fatGrams'),assumptions:[...new Set(values.map(value=>value!.assumptions))].join('；').slice(0,500)}));}catch{/* Out-of-range totals are not displayed. */}
 }
 return results;
}
export function createRoutedNutritionEstimator(router:ProviderRouter){
 return async(run:TrustedRunContext,context:DailyDietContext):Promise<NutritionEstimate[]>=>{
  const deadlineAt=new Date(Math.min(run.deadlineAt.getTime()-15_000,Date.now()+20_000)).toISOString();
  return estimateProviderNutrition(run,context,async(food,key)=>{
   const result=await router.execute<Nutrients>({providerType:'nutrition',request:{foodName:food.foodName,amount:food.amount,unit:food.unit},requestSchema:StrictObject({foodName:Type.String({minLength:1,maxLength:30}),amount:Type.Number({exclusiveMinimum:0,maximum:100_000}),unit:Type.String({minLength:1,maxLength:20})}),responseSchema:MealNutrientsSchema,
    context:{householdId:run.householdId,runId:run.runId,...(run.lease?{taskRecordId:run.lease.taskRecordId}:{}),configSnapshotId:router.dependencies.registry.snapshotId,purpose:'meal-nutrition/v1',idempotencyKey:run.runId+':nutrition:'+key,deadlineAt,signal:run.signal,trace:{requestId:run.runId}},
    invoke:async(provider,request,_attempt,_signal,attemptContext)=>(provider as {analyzeMeal(request:FoodPortion,context:ProviderAttemptContext):Promise<ProviderResult<Nutrients>>}).analyzeMeal(request as FoodPortion,attemptContext),
   });return result.ok?result.value:undefined;
  });
 };
}
