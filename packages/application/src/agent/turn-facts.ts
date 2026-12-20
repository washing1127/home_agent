import type {ModelTurnRequest} from './types';
import type {ActionProposal} from '../../../contracts/src/actions';
import {dietSummaryParts} from '../nutrition/food-summary';
import {eventLocalDate} from './skills/family-updates';
import {resolveDietScopeDate} from '../health-insights/daily-diet-context';

type Clock = NonNullable<ModelTurnRequest['timeContext']>;

function relativeDate(clock:Clock, expression:string) {
  return resolveDietScopeDate({
    occurredAt:null, originalTimeExpression:expression, timePrecision:'day',
    sourceMessageCreatedAt:clock.messageCreatedAt, timezone:clock.timezone,
  });
}

// Literal fragments are hints for reading the source, never health facts or inferred units.
export function reportedNumbers(text:string) {
  // Consume identifiers as a whole so B12 cannot reappear as 2. Keep exercise notation like 3x10.
  const values = text.match(/(?<![a-z0-9])[a-z]+-?\d+(?:\.\d+)?|[+−-]?\d+(?:\.\d+)?(?:[ \t]*(?:kgf|kg|g|ml|kcal|kj|公斤|千克|克|磅|组|次|秒|分钟|毫升|千卡|千焦|%))?/giu)?.filter(value => !/^[a-z]/iu.test(value));
  if (!values?.length || values.length > 16 || values.some(value => value.length > 24)) return {};
  return {reportedNumbers:values.map(value => value.replace(/[ \t]/gu,''))};
}

export function turnFacts(request:ModelTurnRequest) {
  const scope=request.memberScope;
  const clock=request.timeContext;
  return {
    ...(request.previousScaleReading ? {previousScaleReading:request.previousScaleReading} : {}),
    ...(scope?.status==='resolved' ? {subjectRefs:scope.targetMemberRefs} : {}),
    ...(clock ? {currentDate:clock.localDate,previousDate:relativeDate(clock,'昨天'),twoDaysAgo:relativeDate(clock,'前天')} : {}),
    currentActions:request.priorReceipts.map(({action,status,result})=>({action,status,eventKind:result?.eventKind})),
  };
}

const reuse = /(?:和|跟|与)?(?:昨天|昨日|前天|上次|上一顿|之前|早上|中午|晚上).{0,16}(?:一样|相同)|照旧|同上|照搬/u;
function mealName(name:string) {
  return name.replace('早饭','早餐').replace('午饭','午餐').replace('晚饭','晚餐');
}

// Only this narrow form calls for an exact copy. Substitutions and cutoffs are not exact copies.
const exactCopy=/^(?:我)?(?:今天|今日)?(早饭|午饭|晚饭|早餐|午餐|晚餐)(?:吃的)?(?:跟|与|和)(昨天|昨日|前天)(?:的)?(?:一样|相同)[。！!]*$/u;

function referenceMeals(request:ModelTurnRequest, date:string, meal:string){
  const actor=request.identity?.operatorMemberRef;
  const sources=new Map<string,unknown>();
  if(!actor)return sources;
  for(const item of request.retrievedContext??[]){
    if(item.kind!=='health_event'||item.status!=='effective'||item.eventState!=='occurred'||item.category!=='diet'||
      item.memberRefs.length!==1||item.memberRefs[0]!==actor||eventLocalDate(item,request.timeContext?.timezone)!==date)continue;
    if(mealName(dietSummaryParts(item.details).meal)===meal)sources.set(item.targetRef,item.details);
  }
  // The read tool exposes display names, so a name shared by two members cannot establish ownership.
  const label=request.members.find(member=>member.memberRef===actor)?.label;
  if(!label||request.members.filter(member=>member.label===label).length!==1)return sources;
  for(const result of request.toolResults){
    if(result.status!=='succeeded')continue;
    const data=result.data;
    if(!data||typeof data!=='object'||Array.isArray(data)||
      data.source!=='household_health_records'||!Array.isArray(data.records))continue;
    for(const row of data.records){
      if(!row||typeof row!=='object'||Array.isArray(row)||row.kind!=='health_event'||row.status!=='effective'||
        row.category!=='diet'||row.eventState!=='occurred'||row.localDate!==date||typeof row.targetRef!=='string'||
        !Array.isArray(row.members)||row.members.length!==1||row.members[0]!==label)continue;
      if(mealName(dietSummaryParts(row.details).meal)===meal)sources.set(row.targetRef,row.details);
    }
  }
  return sources;
}

function foodKey(foods:string[]){
  return JSON.stringify(foods.map(food=>food.replace(/\s+/gu,'').replace(/(\d)g$/iu,'$1克')).sort());
}

// Check only new intakes. A correction can legitimately refer to a much earlier source.
export function mealConflict(request:ModelTurnRequest, proposals:ActionProposal[]) {
  if (!request.dietSkill || request.familyUpdates) return;
  const current=request.messages.find(m=>m.role==='user' && m.evidenceRef===request.currentMessageRef);
  if (!current || request.attachmentMessageRefs?.length) return;
  const text=current.text.trim();
  const exact=exactCopy.exec(text.replace(/\s+/gu,''));
  const copying=!!exact||reuse.test(text);
  const copied:string[]=[];
  const day=/^(今天|今日|昨[天日]|前天|昨晚|今早|昨早|今晚)/u.exec(text)?.[1];
  const singleDay=day && !/今天|今日|昨[天日]|前天|今早|昨早|昨晚|今晚|明天|周[一二三四五六日天]|\d+月|\d+号/u.test(text.slice(day.length));
  for(const proposal of proposals){
    if(proposal.action!=='health_event.record')continue;
    const {eventKind,eventState,details,occurredAt}=proposal.payload;
    if(eventKind!=='diet'||eventState!=='occurred')continue;
    if(!proposal.sourceRefs.includes(current.evidenceRef)){
      if(exact)return 'mealDetails' as const;
      continue;
    }
    if(copying){
      const parts=dietSummaryParts(details);
      if(!parts.complete||parts.foods.some(food=>reuse.test(food)||/^同昨[日天]$/u.test(food)))return 'mealDetails' as const;
      if(exact){
        const refs=proposal.payload.relatedMemberRefs;
        if(refs.length!==1||refs[0]!==request.identity?.operatorMemberRef||
          mealName(parts.meal)!==mealName(exact[1]!))return 'mealDetails' as const;
        if(!request.timeContext||occurredAt.localDate!==request.timeContext.localDate)return 'mealDate' as const;
        copied.push(...parts.foods);
      }
    }
    if(!copying && singleDay && request.timeContext && proposals.length===1 &&
       proposal.sourceRefs.length===1 && occurredAt.localDate){
      const expected=relativeDate(request.timeContext,day);
      if(expected && expected!==occurredAt.localDate)return 'mealDate' as const;
    }
  }
  if(exact&&copied.length&&request.timeContext){
    const date=relativeDate(request.timeContext,exact[2]!);
    if(!date)return 'mealDate' as const;
    const meals=referenceMeals(request,date,mealName(exact[1]!));
    const parts=[...meals.values()].map(dietSummaryParts);
    if(parts.some(part=>!part.complete))return 'mealDetails' as const;
    const expected=[...new Set(parts.map(part=>foodKey(part.foods)))];
    if(expected.length!==1||expected[0]!==foodKey(copied))return 'mealDetails' as const;
  }
}
