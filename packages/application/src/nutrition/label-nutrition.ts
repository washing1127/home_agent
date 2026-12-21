import type {NutritionEstimate} from '../../../contracts/src/nutrition';
import {dietFoodAmount,dietFoodUnit} from './food-fields';

type Nutrients=Omit<NutritionEstimate,'eventRef'|'foodItems'>;
export type LabelNutritionResult={present:true;basisValid:boolean;values:Nutrients};
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const keys=['energyKcal','energyKj','proteinGrams','fatGrams','carbohydrateGrams'] as const;
const nulls=()=>({energyKcal:null,proteinGrams:null,fatGrams:null,carbohydrateGrams:null});
const number=(value:unknown,max:number):number|null=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=max?value:null;
function unit(value:unknown):{dimension:string;scale:number}|undefined{
 if(typeof value!=='string')return undefined;
 const text=value.trim().toLowerCase();
 if(['g','克'].includes(text))return{dimension:'mass',scale:1};
 if(['kg','公斤','千克'].includes(text))return{dimension:'mass',scale:1000};
 if(['mg','毫克'].includes(text))return{dimension:'mass',scale:0.001};
 if(['ml','毫升'].includes(text))return{dimension:'volume',scale:1};
 if(['l','升'].includes(text))return{dimension:'volume',scale:1000};
 return text&&text.length<=20?{dimension:text,scale:1}:undefined;
}
function quantity(value:unknown,unitValue:unknown):{amount:number;dimension:string}|undefined{
 const nested=object(value);if(nested)return quantity(nested.value??nested.amount??nested.quantity,nested.unit??unitValue);
 if(typeof value==='string'){
  // Only a single whole container with explicit net weight or volume is unambiguous.
  const text=value.normalize('NFKC').trim();
  const pack=/^(?:1|一)\s*(盒|瓶|罐|包|袋)\s*(?:\(([^()]+)\)|([^()]+))$/u.exec(text);
  const size=pack?.[2]??pack?.[3];
  const measured=size && /^\s*\d+(?:\.\d+)?\s*(?:毫升|升|ml|l|公斤|千克|克|kg|g)\s*$/iu.test(size);
  const match=/^(\d+(?:\.\d+)?)\s*([a-zA-Z\u4e00-\u9fff]+)?$/u.exec(measured?size.trim():text);
  if(!match)return undefined;
  const embedded=match[2]?unit(match[2]):undefined,declared=measured&&unitValue===pack?.[1]?undefined:unit(unitValue);
  if(embedded&&declared&&(embedded.dimension!==declared.dimension||embedded.scale!==declared.scale))return undefined;
  return quantity(Number(match[1]),match[2]??unitValue);
 }
 const u=unit(unitValue);
 return typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=100_000&&u?{amount:value*u.scale,dimension:u.dimension}:undefined;
}
/** Read only explicit label fields; undefined means no label, never permission to guess its basis. */
export function readLabelNutrition(value:unknown):LabelNutritionResult|undefined{
 const item=object(value);if(!item)return undefined;
 const nested=object(item.nutritionLabel);
 if(!nested&&!Object.hasOwn(item,'nutritionLabel')&&!keys.some(key=>Object.hasOwn(item,key)))return undefined;
 const label=nested??item;
 const note=[item.note,item.notes].filter(x=>typeof x==='string').join(' ');
 // Backward compatibility for already persisted, explicitly per-100g labels.
 const basis=label.basis??item.nutritionBasis??(/每\s*100\s*(?:克|g)(?![a-z])/iu.test(note)?'per100g':/每\s*100\s*(?:毫升|ml)(?![a-z])/iu.test(note)?'per100ml':undefined);
 const amount=quantity(dietFoodAmount(item) ?? item.amountText,dietFoodUnit(item));
 let factor:number|undefined;
 if(basis==='consumed')factor=1;
 else if(basis==='per100g'&&amount?.dimension==='mass')factor=amount.amount/100;
 else if(basis==='per100ml'&&amount?.dimension==='volume')factor=amount.amount/100;
 else if(basis==='perServing'){
  const serving=quantity(label.servingAmount,label.servingUnit);
  if(amount&&serving&&amount.dimension===serving.dimension)factor=amount.amount/serving.amount;
 }
 if(factor===undefined||!Number.isFinite(factor)||factor<=0)return{present:true,basisValid:false,values:{...nulls(),assumptions:'用户标签口径或食用份量未明确，未采用通用食物数据替换。'}};
 const energy=number(label.energyKcal,20_000)??(number(label.energyKj,83_680)===null?null:number(label.energyKj,83_680)!/4.184);
 const scaled=(n:number|null,max:number)=>n===null||n*factor>max?null:n*factor;
 const values={energyKcal:scaled(energy,20_000),proteinGrams:scaled(number(label.proteinGrams,2_000),2_000),fatGrams:scaled(number(label.fatGrams,2_000),2_000),carbohydrateGrams:scaled(number(label.carbohydrateGrams,5_000),5_000),assumptions:`用户标签（${basis==='consumed'?'本次摄入总量':basis==='perServing'?'每份':basis==='per100ml'?'每100毫升':'每100克'}），按明确食用份量换算；未提供或无效的营养项保留未知。`};
 return{present:true,basisValid:true,values};
}
