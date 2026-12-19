import type { RetrievalIntent } from './types';
type PlanningInput={householdId:string;actorMemberId:string;queryText:string;members:readonly {id:string;label:string}[];now:Date};
export type MemberScope = { status:'resolved'|'ambiguous'|'unresolved'; targetMemberIds:string[]; requestedTerms:string[] };
/** Resolve only against the supplied household roster; uncertainty never means "my records". */
export function resolveMemberScope(input:Pick<PlanningInput,'actorMemberId'|'queryText'|'members'>):MemberScope {
 const result=(status:MemberScope['status'],targetMemberIds:string[],requestedTerms:string[]):MemberScope=>({status,targetMemberIds:[...new Set(targetMemberIds)],requestedTerms});
 let query=input.queryText.trim().replace(/^不是[^，,。]+[，,]\s*是/u,'');
 const excludeSelf=/除了我(?:自己)?|除我(?:自己)?(?:以外|之外)?/u.test(query);
 if(excludeSelf)query=query.replace(/除了我(?:自己)?(?:以外|之外)?|除我(?:自己)?(?:以外|之外)?/gu,'').replace(/^[，,\s]+/u,'');
 if(/不要(?:查|看|问)|别(?:查|看|问)|不是|不包括|除了|除.+(?:以外|之外)/u.test(query))return result('unresolved',[],[input.queryText]);
 const others=/其他(?:家庭)?成员|其余(?:家庭)?成员|其他家人|其他人/u.test(query);
 const everyone=/全家|所有(?:家庭)?成员|全体(?:家庭)?成员|全家人|家里人|大家/u.test(query);
 const coordinatedSelf=/(?:我|自己|本人)(?:和|与|及|、)(?:其他|其余)|(?:其他(?:家庭)?成员|其余(?:家庭)?成员|其他家人|其他人)(?:和|与|及|、)(?:我|自己|本人)/u.test(query);
 if(others||everyone)return result('resolved',input.members.filter(member=>!((others&&!coordinatedSelf)||excludeSelf)||member.id!==input.actorMemberId).map(member=>member.id),[others&&!coordinatedSelf?'其他成员':'全家']);
 query=query.replace(/^(?:(?:请)?(?:帮我|给我)?(?:看看|看一下|查询一下|查询|查一下|查查|问一下|问问|请问)|我想(?:问问|问|看看|看|了解)|请问)\s*/u,'');
 query=query.replace(/^那(?=我|本人|自己)/u,'');
 query=query.replace(/^(?:我家|我们家|家里)(?:的)?/u,'');
 // Full roster names may appear after an introductory phrase or after a date.
 // Keep the older full-name behavior, but never silently drop an unknown
 // person in an explicitly coordinated list.
 const mentioned=input.members.filter(member=>member.label&&query.includes(member.label)).filter(member=>!input.members.some(other=>other.id!==member.id&&other.label.length>member.label.length&&other.label.includes(member.label)&&query.includes(other.label)));
 const withoutNames=mentioned.reduce((text,member)=>text.replaceAll(member.label,''),query);
 if(mentioned.length&&!/(?:和|与|及|、|还有)/u.test(withoutNames))return result('resolved',mentioned.map(member=>member.id),mentioned.map(member=>member.label));
 // A short personal follow-up changes the subject, even if the topic stays the same.
 if(/^(?:我(?:自己)?|本人|自己)(?:呢|(?:还|也)?(?:有必要|需要|要不要|要|应该|能不能|可以)(?:吃|喝|补充|补|服用|用|继续吃|继续喝)?[吗嘛么呢]?)[:：，,。？?！!]*$/u.test(query))return result('resolved',[input.actorMemberId],['自己']);
 // Clear first-person reports are not unresolved person names.
 if(/^我(?:自己)?(?:吃(?:了|过|的)|喝(?:了|过|的)|睡(?:了|得|过)|称(?:了|重)|量了|测了|跑了|走了|练了)/u.test(query))return result('resolved',[input.actorMemberId],['自己']);

 const boundary=/(?:(?<=.)有必要吃|最近|近期|近况|怎么样|怎样|咋样|如何|情况|今天|昨天|昨晚|今早|上周|这周|这几天|体温|血压|体重|身高|测量|睡眠|睡觉|饮食|早餐|午餐|晚餐|运动|训练|体检|就诊|症状|有没有|有什么)/u.exec(query);
 const subject=(boundary?query.slice(0,boundary.index):query).replace(/[的，,：:？?。\s]+$/gu,'').trim();
 if(!subject||/^(?:请)?(?:结合|根据|记录|记一下|记下|帮我记录|帮我记)/u.test(subject))return result('resolved',[input.actorMemberId],['自己']);
 const terms=subject.split(/和|与|及|、|还有/u).map(term=>term.trim()).filter(Boolean);
 const ids:string[]=[];let ambiguous=false,unknown=false;
 for(const term of terms){
  if(/^(?:我|自己|本人|我自己)$/u.test(term)){ids.push(input.actorMemberId);continue;}
  const exact=input.members.filter(member=>member.label===term);
  const candidates=exact.length?exact:term.length>=2?input.members.filter(member=>member.label.includes(term)):[];
  if(candidates.length===1)ids.push(candidates[0]!.id);else if(candidates.length>1)ambiguous=true;else unknown=true;
 }
 // A question about benefits supplies no member name. Only an explicit
 // first-person dietary condition can add a personal scope here.
 if(boundary&&unknown&&!ambiguous&&!ids.length&&!mentioned.length&&!excludeSelf&&terms.length===1&&
    /^有什么(?:好处|好的|优点|益处|营养价值|作用|坏处)(?:[啊呀呢吗嘛么]|[？?。！!，,\s]|$)/u.test(query.slice(boundary.index))){
  if(/[？?。！!，,\s](?:如果|假如|要是)?我(?:每天|天天|平时|经常)?(?:吃|喝|补充)/u.test(query)&&!/[他她]|给|和|与|还有谁/u.test(query))return result('resolved',[input.actorMemberId],['自己']);
  return result('unresolved',[],[]);
 }
 if(unknown)return result('unresolved',[],terms);
 if(ambiguous)return result('ambiguous',[],terms);
 return result('resolved',ids,terms);
}
const themes:[RegExp,string][]=[[/体温|血压|体重|身高|测量/,'measurement'],[/睡眠|睡觉/,'sleep'],[/饮食|吃了|食物|早餐|午餐|晚餐/,'diet'],[/运动|训练/,'exercise'],[/体检|就诊|医疗/,'medical'],[/头疼|头痛|腹泻|发烧|咳嗽|疼痛|症状/,'symptom']];
function previousShanghaiWeek(now:Date){const shifted=new Date(now.getTime()+8*3_600_000),day=(shifted.getUTCDay()+6)%7;const startLocal=Date.UTC(shifted.getUTCFullYear(),shifted.getUTCMonth(),shifted.getUTCDate()-day-7)-8*3_600_000;return{from:new Date(startLocal).toISOString(),to:new Date(startLocal+7*86_400_000).toISOString()};}
export class RetrievalPlanner{plan(input:PlanningInput):RetrievalIntent{const scope=resolveMemberScope(input),matches=themes.map(([pattern,category])=>({match:input.queryText.match(pattern),category})).filter(value=>value.match),symptom=matches.find(value=>value.category==='symptom'),medical=matches.find(value=>value.category==='medical'),theme=symptom??medical??matches[0],multiTheme=!symptom&&!medical&&matches.length>1,categories=symptom?['symptom','sleep','diet','daily_health']:medical?['medical','measurement','symptom','examination']:multiTheme?[...new Set(matches.map(value=>value.category))]:theme?[theme.category]:undefined,keywordCategories=symptom?['symptom']:medical?['medical']:undefined,week=/上周/.test(input.queryText)?previousShanghaiWeek(input.now):undefined,recent=/最近|近期/.test(input.queryText)?new Date(input.now.getTime()-30*86_400_000).toISOString():undefined;return{householdId:input.householdId,targetMemberIds:scope.targetMemberIds,queryText:multiTheme?'':theme?.match?.[0]??'',partitions:['effective','pending_confirmation'],includeHouseholdEvents:true,...(categories?{categories}:{}),...(keywordCategories?{keywordCategories}:{}),...(week?week:recent?{from:recent,to:input.now.toISOString()}:{})};}}
