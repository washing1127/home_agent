import {parseOrThrow} from '../../../contracts/src/common';
import {NutritionEstimatesSchema,type NutritionEstimate} from '../../../contracts/src/nutrition';
import {SafeError} from '../../../contracts/src/errors';
import type {DietNutritionArchive} from '../agent/types';
import type {DailyDietContext} from '../health-insights/daily-diet-context';
import {buildNutritionSummary} from './summary';

export const emptyNutritionArchive=():DietNutritionArchive=>({providerEstimates:[],modelEstimates:[]});
/** Preferred values win without relabelling model estimates as food-database data. */
export function preferNutritionArchive(preferred:DietNutritionArchive,fallback:DietNutritionArchive):DietNutritionArchive{
 const refs=new Set([...preferred.providerEstimates,...preferred.modelEstimates].map(item=>item.eventRef));
 return {providerEstimates:[...preferred.providerEstimates,...fallback.providerEstimates.filter(item=>!refs.has(item.eventRef))],modelEstimates:[...preferred.modelEstimates,...fallback.modelEstimates.filter(item=>!refs.has(item.eventRef))]};
}
export function validateNutritionArchive(context:DailyDietContext,value:DietNutritionArchive):DietNutritionArchive{
 const result={providerEstimates:parseOrThrow(NutritionEstimatesSchema,value.providerEstimates),modelEstimates:parseOrThrow(NutritionEstimatesSchema,value.modelEstimates)};
 const providers=new Set(result.providerEstimates.map(item=>item.eventRef));
 if(result.modelEstimates.some(item=>providers.has(item.eventRef))||!buildNutritionSummary(context,result.modelEstimates,result.providerEstimates).modelEstimatesAccepted)throw new SafeError({code:'NUTRITION_ARCHIVE_INVALID',category:'validation',retryable:false,userMessage:'营养存档资料无效。'});
 return result;
}
export function remainingNutritionContext(context:DailyDietContext,known:DietNutritionArchive):DailyDietContext{
 const refs=new Set([...known.providerEstimates,...known.modelEstimates].map(item=>item.eventRef));
 return {...context,groups:context.groups.map(group=>({...group,items:group.items.filter(item=>!refs.has(item.eventRef))})).filter(group=>group.items.length)};
}
export function mergeModelEstimates(saved:readonly NutritionEstimate[],fresh:readonly NutritionEstimate[]):NutritionEstimate[]{
 const refs=new Set(saved.map(item=>item.eventRef));return [...saved,...fresh.filter(item=>!refs.has(item.eventRef))];
}
