import {parseOrThrow} from '../../../contracts/src/common';
import {NutritionEstimatesSchema,type NutritionEstimate} from '../../../contracts/src/nutrition';
type Context={coverageNotes?:readonly string[];groups:readonly {memberRef:string;date:string|null;timezone:string;complete:boolean;coverageNotes?:readonly string[];items:readonly {eventRef:string;isCurrent:boolean;intakeStatus?:string}[]}[]};
const nutrients=[['energyKcal','热量','千卡'],['proteinGrams','蛋白质','克'],['carbohydrateGrams','碳水','克'],['fatGrams','脂肪','克']] as const;
function describe(items:readonly (NutritionEstimate|undefined)[]):string{
 return nutrients.map(([key,label,unit])=>items.length&&items.every(item=>item?.[key]!==null&&item?.[key]!==undefined)
  ? `${label}约 ${Math.round(items.reduce((sum,item)=>sum+item![key]!,0)*10)/10} ${unit}`:`${label}暂缺`).join('，');
}
export function renderNutritionReply(context:Context|undefined,raw:unknown,members:readonly {memberRef:string;label:string}[],options:{providerEstimates?:NutritionEstimate[]}={}):string{
 if(!context?.groups.length)return '营养估算暂不可用；饮食记录结果以上方说明为准。';
 const providerValues=parseOrThrow(NutritionEstimatesSchema,options.providerEstimates??[]);
 const known=new Set(context.groups.flatMap(group=>group.items.filter(item=>item.intakeStatus!=='unknown').map(item=>item.eventRef)));
 const provider=new Map(providerValues.filter(item=>known.has(item.eventRef)).map(item=>[item.eventRef,item]));
 let values:NutritionEstimate[];
 try{
  values=parseOrThrow(NutritionEstimatesSchema,raw??[]);
  const refs=new Set(context.groups.flatMap(group=>group.items.map(item=>item.eventRef)));
  if(new Set(values.map(item=>item.eventRef)).size!==values.length||values.some(item=>!refs.has(item.eventRef)))throw new Error('invalid estimate references');
  const unknown=new Set(context.groups.flatMap(group=>group.items.filter(item=>item.intakeStatus==='unknown').map(item=>item.eventRef)));
  if(values.some(item=>unknown.has(item.eventRef)&&nutrients.some(([key])=>item[key]!==null)))throw new Error('unknown personal intake');
 }catch{
  if(!provider.size)return '营养估算暂不可用；饮食记录结果以上方说明为准。';
  // A malformed model estimate must not discard independently validated provider data.
  values=[];
 }
 const estimates=new Map([...values.map(item=>[item.eventRef,item] as const),...provider]);
 const result=context.groups.map(group=>{
  const current=group.items.filter(item=>item.isCurrent).map(item=>estimates.get(item.eventRef));
  const all=group.items.map(item=>estimates.get(item.eventRef));
  const covered=all.filter(item=>item&&nutrients.every(([key])=>item[key]!==null)).length;
  const complete=group.complete&&group.date!==null&&covered===all.length;
  const label=members.find(member=>member.memberRef===group.memberRef)?.label??'该成员';
  const assumptions=[...new Set(all.flatMap(item=>item?[(provider.has(item.eventRef)?'薄荷换算：':'模型假设：')+item.assumptions]:[]))].slice(0,8);
  const providerCount=all.filter(item=>item&&provider.has(item.eventRef)).length;
  const source=providerCount?(all.some(item=>item&&!provider.has(item.eventRef))?'薄荷食物数据与模型粗估混合':'薄荷食物数据（份量估算）'):'模型粗估';
  return [
   `${label} · ${group.date??'日期不明确'} · 营养估算（${source}）`,
   `本次饮食：${describe(current)}。`,
   group.date===null?'日期不明确，暂不能计算当天累计。':`${complete?'当天已记录饮食累计':'已覆盖记录小计（累计不完整）'}：${describe(all.filter((item):item is NutritionEstimate=>!!item))}。`,
   `完整估算 ${covered}/${all.length} 条饮食；不包含未记录的摄入。`,
   ...group.coverageNotes??[],
   ...(assumptions.length?[`估算依据/假设：${assumptions.join('；')}`]:['缺少可用估算，不能将缺失值按零计算。']),
  ].join('\n');
 });
 const bounded:string[]=[...(context.coverageNotes??[])];
 for(const part of result){if([...bounded,part].join('\n\n').length>6000){bounded.push('部分营养分组未展示，摘要达到长度上限。');break;}bounded.push(part);}
 return bounded.join('\n\n');
}
