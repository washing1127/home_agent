import {hasUnresolvedIntake} from './intake-qualifiers';
import {Type,type Static} from '@sinclair/typebox';
import {StrictObject,parseOrThrow,type JsonValue} from '../../../contracts/src/common';
import {NutritionEstimateSchema,type NutritionEstimate} from '../../../contracts/src/nutrition';
import type {DailyDietContext} from '../health-insights/daily-diet-context';
import type {TrustedRunContext} from '../agent/types';
import type {ProviderRouter} from '../providers/router';
import type {ProviderAttemptContext,ProviderResult} from '../providers/types';

export const MealNutrientsSchema=Type.Omit(NutritionEstimateSchema,['eventRef']);
type Nutrients=Static<typeof MealNutrientsSchema>;
const object=(value:JsonValue):Record<string,JsonValue>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value:undefined;
export type FoodPortion={foodName:string;amount:number;unit:string};
function portion(value:JsonValue|undefined,unit?:JsonValue):{amount:number;unit:string}|undefined{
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
 const source=root.foods??root.food??root;
 const items=Array.isArray(source)?source:[typeof source==='string'?{...root,name:source}:source];
 if(!items.length||items.length>16)return[];
 const result:FoodPortion[]=[];
 for(const raw of items){
  const item=object(raw);if(!item||hasUnresolvedIntake(item))return[];
  const name=item.name??item.foodName??item.food_name??item.food;
  const amount=portion(item.amount??item.quantity??item.portion??item.serving??item.servings??item.value,item.unit);
  if(typeof name!=='string'||!name.trim()||name.trim().length>30||!amount)return[];
  result.push({foodName:name.trim(),...amount});
 }
 return result;
}
export async function estimateProviderNutrition(run:TrustedRunContext,context:DailyDietContext,invoke:(food:FoodPortion,key:string)=>Promise<Nutrients|undefined>,options:{maxCalls?:number}={}):Promise<NutritionEstimate[]>{
 let remaining=options.maxCalls??8;
 const items=[...new Map(context.groups.flatMap(group=>group.items).map(item=>[item.eventRef,item])).values()].sort((a,b)=>Number(b.isCurrent)-Number(a.isCurrent));
 const results:NutritionEstimate[]=[];
 for(const item of items){
  if(run.signal.aborted)break;
  if(item.intakeStatus!=='reported')continue;
  const texts=foodPortions(item.details);if(!texts.length||texts.length>remaining)continue;
  remaining-=texts.length;
  const values:(Nutrients|undefined)[]=[];
  for(let offset=0;offset<texts.length;offset+=4){
   values.push(...await Promise.all(texts.slice(offset,offset+4).map(async(text,index)=>{try{const value=await invoke(text,item.eventRef+':'+(offset+index));return value?parseOrThrow(MealNutrientsSchema,value):undefined;}catch{return undefined;}})));
  }
  if(values.some(value=>!value))continue;
  const sum=(key:'energyKcal'|'proteinGrams'|'carbohydrateGrams'|'fatGrams')=>values.some(value=>value![key]===null)?null:Math.round(values.reduce((total,value)=>total+value![key]!,0)*10)/10;
  try{results.push(parseOrThrow(NutritionEstimateSchema,{eventRef:item.eventRef,energyKcal:sum('energyKcal'),proteinGrams:sum('proteinGrams'),carbohydrateGrams:sum('carbohydrateGrams'),fatGrams:sum('fatGrams'),assumptions:[...new Set(values.map(value=>value!.assumptions))].join('；').slice(0,500)}));}catch{/* Out-of-range totals are not displayed. */}
 }
 return results;
}
export function createRoutedNutritionEstimator(router:ProviderRouter){
 return async(run:TrustedRunContext,context:DailyDietContext):Promise<NutritionEstimate[]>=>{
  const deadlineAt=new Date(Math.min(run.deadlineAt.getTime()-15_000,Date.now()+20_000)).toISOString();
  return estimateProviderNutrition(run,context,async(food,key)=>{
   const result=await router.execute<Nutrients>({providerType:'nutrition',request:food,requestSchema:StrictObject({foodName:Type.String({minLength:1,maxLength:30}),amount:Type.Number({exclusiveMinimum:0,maximum:100_000}),unit:Type.String({minLength:1,maxLength:20})}),responseSchema:MealNutrientsSchema,
    context:{householdId:run.householdId,runId:run.runId,...(run.lease?{taskRecordId:run.lease.taskRecordId}:{}),configSnapshotId:router.dependencies.registry.snapshotId,purpose:'meal-nutrition/v1',idempotencyKey:run.runId+':nutrition:'+key,deadlineAt,signal:run.signal,trace:{requestId:run.runId}},
    invoke:async(provider,request,_attempt,_signal,attemptContext)=>(provider as {analyzeMeal(request:FoodPortion,context:ProviderAttemptContext):Promise<ProviderResult<Nutrients>>}).analyzeMeal(request as FoodPortion,attemptContext),
   });return result.ok?result.value:undefined;
  });
 };
}
