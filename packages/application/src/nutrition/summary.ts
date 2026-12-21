import {parseOrThrow} from '../../../contracts/src/common';
import {SafeError} from '../../../contracts/src/errors';
import {NutritionContextSchema,NutritionEstimatesSchema,type NutritionEstimate} from '../../../contracts/src/nutrition';
import {DAILY_DIET_CONTEXT_LIMITS,type DailyDietContext,type DailyDietItem} from '../health-insights/daily-diet-context';

export const NUTRIENT_KEYS=['energyKcal','proteinGrams','carbohydrateGrams','fatGrams'] as const;
export type NutrientKey=typeof NUTRIENT_KEYS[number];
export interface NutrientTotal {
 readonly value:number|null;
 readonly countedCount:number;
 readonly missingCount:number;
}
export interface NutritionTotals {
 /** Counts diet records, not expected meals or servings. */
 readonly itemCount:number;
 readonly unknownIntakeCount:number;
 readonly incompleteEventRefs:readonly string[];
 readonly partial:boolean;
 readonly nutrients:Readonly<Record<NutrientKey,NutrientTotal>>;
}
export type NutritionSummaryEstimate=NutritionEstimate & {readonly source:'authoritative'|'model'};
export interface NutritionSummaryGroup {
 readonly memberRef:string;
 readonly date:string|null;
 readonly timezone:string;
 readonly current:NutritionTotals;
 /** Unknown dates never participate in a daily total. */
 readonly daily:NutritionTotals|null;
 readonly coverageNotes:readonly string[];
 readonly estimates:readonly NutritionSummaryEstimate[];
}
export interface NutritionSummary {
 readonly modelEstimatesAccepted:boolean;
 readonly coverageNotes:readonly string[];
 readonly groups:readonly NutritionSummaryGroup[];
}

const invalid=()=>new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'营养汇总资料无效。'});
function validatedEstimates(raw:unknown,items:ReadonlyMap<string,DailyDietItem>):NutritionEstimate[]{
 const estimates=parseOrThrow(NutritionEstimatesSchema,raw);
 const seen=new Set<string>();
 for(const value of estimates){
  const item=items.get(value.eventRef);
  if(!item||seen.has(value.eventRef))throw invalid();
  seen.add(value.eventRef);
  if(item.intakeStatus==='unknown'&&NUTRIENT_KEYS.some(key=>value[key]!==null))throw invalid();
 }
 return estimates;
}
function totals(items:readonly DailyDietItem[],estimates:ReadonlyMap<string,NutritionSummaryEstimate>,coverageComplete:boolean):NutritionTotals{
 const nutrients=Object.fromEntries(NUTRIENT_KEYS.map(key=>{
  const values=items.flatMap(item=>{
   if(item.intakeStatus==='unknown')return[];
   const value=estimates.get(item.eventRef)?.[key];
   return value===undefined||value===null?[]:[value];
  });
  const result:NutrientTotal={value:values.length?Math.round(values.reduce((sum,value)=>sum+value,0)*10)/10:null,countedCount:values.length,missingCount:items.length-values.length};
  return[key,result];
 })) as Record<NutrientKey,NutrientTotal>;
 const incompleteEventRefs=items.filter(item=>item.intakeStatus==='unknown'||
  NUTRIENT_KEYS.some(key=>estimates.get(item.eventRef)?.[key]==null)||
  estimates.get(item.eventRef)?.foodItems?.some(food=>NUTRIENT_KEYS.some(key=>food[key]===null))).map(item=>item.eventRef);
 return {incompleteEventRefs,itemCount:items.length,unknownIntakeCount:items.filter(item=>item.intakeStatus==='unknown').length,partial:!coverageComplete||incompleteEventRefs.length>0,nutrients};
}

/** Builds a bounded arithmetic snapshot for the next model turn; never changes records or prose. */
export function buildNutritionSummary(context:DailyDietContext,modelEstimates:unknown,authoritativeEstimates:NutritionEstimate[]):NutritionSummary{
 const validated=parseOrThrow(NutritionContextSchema,context);
 const items=new Map<string,DailyDietItem>(),groups=new Set<string>();
 const bindings=new Map<string,{memberRef:string;timezones:Set<string>;signature:string}>();
 let itemCount=0;
 for(const group of validated.groups){
  // Undated scopes are separate meals; dated scopes include the timezone used
  // by buildDailyDietContext to project their calendar boundaries.
  const key=JSON.stringify([group.memberRef,group.date,group.timezone]);
  if(group.date!==null&&groups.has(key))throw invalid();
  if(group.date!==null)groups.add(key);
  const groupRefs=new Set<string>();
  for(const item of group.items){
   if(++itemCount>DAILY_DIET_CONTEXT_LIMITS.maxTotalItems||groupRefs.has(item.eventRef))throw invalid();
   groupRefs.add(item.eventRef);
   const signature=JSON.stringify(item),prior=bindings.get(item.eventRef);
   if(prior){
    // A stored event may be visible under two timezone projections, but never
    // transfer its values to another member or silently accept changed data.
    if(prior.memberRef!==group.memberRef||prior.timezones.has(group.timezone)||prior.signature!==signature)throw invalid();
    prior.timezones.add(group.timezone);
   }else bindings.set(item.eventRef,{memberRef:group.memberRef,timezones:new Set([group.timezone]),signature});
   items.set(item.eventRef,item);
  }
 }
 const authoritative=validatedEstimates(authoritativeEstimates,items);
 let model:NutritionEstimate[]=[],modelEstimatesAccepted=true;
 try{model=validatedEstimates(modelEstimates??[],items);}catch{modelEstimatesAccepted=false;}
 const estimates=new Map<string,NutritionSummaryEstimate>();
 for(const value of model)if(items.get(value.eventRef)!.intakeStatus!=='unknown')estimates.set(value.eventRef,{...value,source:'model'});
 // Replacing the whole event intentionally preserves authoritative nulls as unknown.
 for(const value of authoritative)if(items.get(value.eventRef)!.intakeStatus!=='unknown')estimates.set(value.eventRef,{...value,source:'authoritative'});
 return {
  modelEstimatesAccepted,
  coverageNotes:[...validated.coverageNotes],
  groups:validated.groups.map(group=>({
   memberRef:group.memberRef,date:group.date,timezone:group.timezone,
   current:totals(group.items.filter(item=>item.isCurrent),estimates,validated.currentEntriesComplete!==false),
   daily:group.date===null?null:totals(group.items,estimates,group.complete),
   coverageNotes:[...group.coverageNotes],
   estimates:group.items.flatMap(item=>{const value=estimates.get(item.eventRef);return value?[{...value}]:[];}),
  })),
 };
}
