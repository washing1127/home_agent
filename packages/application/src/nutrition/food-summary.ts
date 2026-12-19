import {dietFoodItems,dietFoodName,dietFoodAmount,dietFoodUnit} from './food-fields';
import {hasUnresolvedIntake} from './intake-qualifiers';
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const text=(value:unknown):string=>typeof value==='string'?value.trim().replace(/\s+/gu,' '):'';
function portion(value:unknown,unit:unknown):string{
 if(typeof value==='number')return Number.isFinite(value)&&value>=0?String(value)+text(unit):'';
 if(typeof value==='string')return text(value)+(text(unit)&&!text(value).endsWith(text(unit))?text(unit):'');
 const item=object(value);return item?portion(item.value??item.amount??item.quantity,item.unit??unit):'';
}
/** Render only known persisted food/portion fields, never object keys or inferred foods. */
export function summarizeDietDetails(details:unknown):string{
 return summarizeDietDetailsResult(details).text;
}
export function summarizeDietDetailsResult(details:unknown):{text:string;complete:boolean}{
 const {meal,foods,complete}=dietSummaryParts(details);
 return {text:[meal,...foods].filter(Boolean).join('，'),complete};
}

export function dietSummaryParts(details:unknown){
 const root=object(details);if(!root||hasUnresolvedIntake(root))return {meal:'',foods:[],complete:false};
 const rawMeal=text(root.meal??root.mealType??root.meal_type??root['餐次']);
 const meals:Record<string,string>={breakfast:'早餐',lunch:'午餐',dinner:'晚餐',snack:'加餐'};
 const meal=meals[rawMeal]??rawMeal;
 const items=dietFoodItems(root);
 let complete=items.length>0;
 const foods=items.flatMap(value=>{
  const item=typeof value==='string'?{name:value}:object(value);if(!item||hasUnresolvedIntake(item)){complete=false;return [];}
  const name=text(dietFoodName(item));if(!name){complete=false;return [];}
  const amount=portion(dietFoodAmount(item),dietFoodUnit(item))||portion(item.grams??item.consumedGrams,'克');
  return [name+amount];
 });
 return {meal,foods,complete};
}
