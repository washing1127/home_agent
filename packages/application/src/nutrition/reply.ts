import {parseOrThrow} from '../../../contracts/src/common';
import {NutritionEstimatesSchema,type NutritionEstimate} from '../../../contracts/src/nutrition';
import {summarizeDietDetailsResult} from './food-summary';
type Context={coverageNotes?:readonly string[];groups:readonly {memberRef:string;date:string|null;timezone:string;complete:boolean;coverageNotes?:readonly string[];items:readonly {eventRef:string;isCurrent:boolean;intakeStatus?:string;details?:unknown}[]}[]};
const nutrients=[['energyKcal','热量','千卡'],['proteinGrams','蛋白质','克'],['carbohydrateGrams','碳水','克'],['fatGrams','脂肪','克']] as const;
function describe(items:readonly (NutritionEstimate|undefined)[]):string{
 return nutrients.map(([key,label,unit])=>{
  const values=items.flatMap(item=>item?.[key]===null||item?.[key]===undefined?[]:[item[key]]);
  return values.length?`${label}约${Math.round(values.reduce((sum,value)=>sum+value,0)*10)/10}${unit}`:`${label}暂缺`;
 }).join('，');
}
const fullyEstimated=(items:readonly (NutritionEstimate|undefined)[])=>items.length>0&&items.every(item=>item&&nutrients.every(([key])=>item[key]!==null));
function today(now:Date|undefined,timezone:string):string|undefined{
 if(!now)return undefined;
 try{const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);return ['year','month','day'].map(type=>parts.find(part=>part.type===type)?.value).join('-');}catch{return undefined;}
}
export function renderNutritionReply(context:Context|undefined,raw:unknown,members:readonly {memberRef:string;label:string}[],options:{providerEstimates?:NutritionEstimate[];operatorMemberRef?:string;now?:Date;advice?:string}={}):string{
 return renderNutritionReplyResult(context,raw,members,options).text;
}
export function renderNutritionReplyResult(context:Context|undefined,raw:unknown,members:readonly {memberRef:string;label:string}[],options:{providerEstimates?:NutritionEstimate[];operatorMemberRef?:string;now?:Date;advice?:string}={}):{text:string;includesAllCurrentRecords:boolean}{
 if(!context?.groups.length)return {text:'营养估算暂不可用；饮食记录结果以上方说明为准。',includesAllCurrentRecords:false};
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
  if(!provider.size)return {text:'营养估算暂不可用；饮食记录结果以上方说明为准。',includesAllCurrentRecords:false};
  // A malformed model estimate must not discard independently validated provider data.
  values=[];
 }
 const estimates=new Map([...values.map(item=>[item.eventRef,item] as const),...provider]);
 const memberCount=new Set(context.groups.map(group=>group.memberRef)).size;
 let includesAllCurrentRecords=context.groups.some(group=>group.items.some(item=>item.isCurrent));
 const result=context.groups.map(group=>{
  const currentItems=group.items.filter(item=>item.isCurrent);
  const current=currentItems.map(item=>estimates.get(item.eventRef));
  const all=group.items.map(item=>estimates.get(item.eventRef));
  const complete=group.complete&&fullyEstimated(all);
  const showMember=memberCount>1||group.memberRef!==options.operatorMemberRef;
  const label=showMember?(members.find(member=>member.memberRef===group.memberRef)?.label??'该成员'):'';
  const providerCount=all.filter(item=>item&&provider.has(item.eventRef)).length;
  const source=providerCount?(all.some(item=>item&&!provider.has(item.eventRef))?'含模型估算':'薄荷参考值'):'模型估算';
  const date=group.date??'日期待补充';
  const summaries=currentItems.map(item=>summarizeDietDetailsResult(item.details));
  if(summaries.some(summary=>!summary.complete))includesAllCurrentRecords=false;
  const recorded=summaries.map(summary=>summary.text).filter(Boolean).join('；');
  const period=group.date===today(options.now,group.timezone)?'今日':group.date;
  return [
   '已记录：',
   [label,date,recorded].filter(Boolean).join('，')+'；',
   `${fullyEstimated(current)?'':'本次已估算合计'}${describe(current)}（${source}）；`,
   group.date===null?'日期待补充，暂不计算当日合计。':`${period}${complete?'累计':'已估算合计'}${describe(all)}；`,
   ...(!complete||!fullyEstimated(current)?['部分记录尚未完整估算，合计仅含已估算部分。']:[]),
  ].join('\n');
 });
 const bounded:string[]=[];
 for(const part of result){if([...bounded,part].join('\n\n').length>6000){includesAllCurrentRecords=false;bounded.push('部分饮食记录未展示，摘要达到长度上限。');break;}bounded.push(part);}
 return {text:bounded.join('\n\n'),includesAllCurrentRecords};
}
