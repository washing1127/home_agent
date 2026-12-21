import type { ActionProposal } from '../../../contracts/src/actions';
import type { ModelTurnRequest } from '../agent/types';
import { localDate, type DietDay, type DailyDietContext } from '../health-insights/daily-diet-context';
import { fingerprint } from '../ports/context';
import { dietFoodItems, dietFoodName } from './food-fields';
import { dietSummaryParts, summarizeDietDetails } from './food-summary';
import type { NutritionSummary } from './summary';

type Edit = NonNullable<ModelTurnRequest['dietEdit']>;
type Review = { memberRef: string; dates: string[]; action?: Edit['action']; detail: boolean; sourceDates: boolean };
const diet = /早餐|早饭|午餐|午饭|晚餐|晚饭|加餐|夜宵|饮食|热量|千卡|大卡|卡路里|kcal|摄入|吃了|营养|蛋白质|碳水|脂肪/iu;
const continued = /这么多|那么多|算错|算的|算出来|怎么算|怎么来|怎么得|怎么会|哪来的|不对|重复|多记|日期|什么时候发|哪天发|总共|合计|累计|多少了|对不上|再算|重算|哪一顿/u;
const relative = /今天|今日|今早|今晚|昨天|昨日|昨早|昨晚|前天|\d{4}-\d{2}-\d{2}/gu;
const readDates = (text: string, today: string) => [...new Set((text.match(relative) ?? []).map(word => {
  if (word.includes('-')) return word;
  const days = word === '前天' ? 2 : word.startsWith('昨') ? 1 : 0;
  return new Date(Date.parse(today + 'T12:00:00Z') - days * 86400000).toISOString().slice(0,10);
}))];

// A short challenge inherits only an uninterrupted diet topic. Advice and new reports stay conversational.
export function dietReview(request: ModelTurnRequest, text: string): Review | 'clarify' | undefined {
  if (!request.timeContext || request.familyUpdates || request.attachmentMessageRefs?.length) return;
  const messages = request.messages.slice(0, request.messages.findIndex(m => m.evidenceRef === request.currentMessageRef))
    .filter(m => !m.parentMessageRef).reverse();
  let recent = false;
  for (const m of messages.slice(0,8)) {
    if (diet.test(m.text)) { recent = true; break; }
    if (m.role === 'user' && !continued.test(m.text)) break;
  }
  const direct = diet.test(text);
  if (/体温|体重|称重|运动|睡眠|跑步|提醒|血压|用药|训练|心率|步数/u.test(text)) return;
  if (!direct && !recent) return;
  const retract = /撤回|撤销|删掉|删除|去掉|取消记录/u.test(text);
  const correct = /改成|改为|改到|改一下|更正|修改|纠正/u.test(text);
  const edit = retract || correct;
  const sourceDates = /日期|哪天发|什么时候发/u.test(text);
  // A new report that also asks for a calculation still needs the recording workflow.
  if (!edit && /(?:吃了|喝了|再加|加了|记下|补记|记一下|记录一下|刚吃|刚喝)(?!多少|几|什么|这么|那么|哪些)/u.test(text)
    && !/你说|你算|算错|重复|记错|多记|这么多|怎么可能|对不上/u.test(text)) return;
  if (!edit && /(?:早|午|晚)[饭餐].*(?:\d+\s*(?:g|ml|克|个|碗|杯)|[一二两三四五六七八九十半][个根碗片杯盒份])/iu.test(text)
    && !/已记|算错|怎么算|怎么可能|你说|重复|记错|这么多|对不上/u.test(text)) return;
  const question = continued.test(text) || /多少|算一下|算算|汇总|明细|核对|统计|列一下|一共|怎么可能|几卡|哪顿|哪餐/u.test(text);
  if (edit && /不要|先别|别删|不用|不想|不准|如果|假如|假设|会怎样|能不能|[吗么？?]|[“”「」"]/u.test(text)) return 'clarify';
  if (!edit && (!question && !(/\d+\s*(?:大卡|千卡|kcal).*[?？]/iu.test(text) && recent) ||
      /建议|应该|适合|目标|消耗|运动|跑步|睡眠|体重|剩余|还能|要吃|打算|计划|假如|如果|明天|每[天日]|上周|这周|最近|每天|每100|正常吗/u.test(text) ||
      /(?:吃了?|喝了?).{0,10}\d+\s*(?:g|克|个|碗|杯|ml)/iu.test(text) && !/算错|怎么算|你说|重复|记错/u.test(text))) return;
  if (!edit && !recent && !/今|昨|前天|已记录|吃了|摄入|\d{4}-/u.test(text)) return;
  if (!edit && !direct && !continued.test(text) && !/一共|明细|核对|再算|重算/u.test(text)) return;
  const scope = request.memberScope;
  if (scope?.status === 'ambiguous' || scope?.kinship && scope.status !== 'resolved' ||
      /他|她|全家|家人|孩子|爸|妈|老婆|老公/u.test(text) && !scope?.kinship) return 'clarify';
  const refs = scope?.targetMemberRefs ?? [];
  if (refs.length > 1) return 'clarify';
  // The member planner also treats conversational prefixes as unknown names.
  // Only allow self for an explicit command (checked again, word for word) or a follow-up.
  if (!refs.length && !edit && scope?.status === 'unresolved') {
    const prefix = text.split(/今天|昨天|前天|早餐|午餐|晚餐|早饭|午饭|晚饭|饮食/u)[0]!;
    if (prefix !== text && !/^(?:我|本人|自己|所以|那么|那|啊|嗯|你|帮我|请|查一下|看看|你说|你算|核对|[？?，,。\s])*$/u.test(prefix)) return 'clarify';
    if (prefix === text && !recent && !/^(?:我|本人|自己|今|昨|\d{4}-)/u.test(text)) return 'clarify';
  }
  const memberRef = refs[0] ?? request.identity?.operatorMemberRef;
  if (!memberRef) return;
  if (recent && memberRef === request.identity?.operatorMemberRef && !/我|本人|自己/u.test(text)) {
    const prior = messages.find(m => m.role === 'user' && diet.test(m.text));
    if (prior && request.members.some(member => member.memberRef !== memberRef &&
        [member.label, ...(member.aliases ?? []), member.relationship].some(term => term && prior.text.includes(term)))) return 'clarify';
  }
  const today = request.timeContext.localDate;
  let dates = readDates(text, today);
  if (!dates.length && /\d+月|\d+[日号]|前几天|上周|那天|周[一二三四五六日天]/u.test(text)) return 'clarify';
  if (!dates.length && sourceDates && !edit) dates = readDates('今天昨天',today);
  if (!dates.length && recent && !edit) {
    for (const prior of messages.slice(0,8)) {
      if (prior.role !== 'user') continue;
      if (!diet.test(prior.text) && !continued.test(prior.text)) break;
      const anchor = prior.createdAt && localDate(prior.createdAt,request.timeContext.timezone) || today;
      dates = readDates(prior.text,anchor);
      if (dates.length) break;
      if (diet.test(prior.text)) { dates = [anchor]; break; }
    }
  }
  if (!dates.length) dates = [today];
  if (dates.length > 2 || dates.some(d => !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0,10) !== d)) return 'clarify';
  if (edit && (retract && correct || dates.length !== 1 || !readDates(text,today).length)) return 'clarify';
  const detail = /怎么算|算的|拆|分别|每|明细|单独|多少|\d+\s*(?:千卡|大卡|kcal)/iu.test(text);
  return { memberRef, dates, detail, sourceDates, ...(edit ? { action: retract ? 'health_event.retract' : 'health_event.correct' } as const : {}) };
}

function names(details: unknown) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return [];
  return dietFoodItems(details as Record<string,unknown>).flatMap(item => {
    const value = typeof item === 'string' ? item : item && typeof item === 'object' ? dietFoodName(item as Record<string,unknown>) : null;
    return typeof value === 'string' && value ? [value] : [];
  });
}

export function selectDietEdit(day: DietDay, text: string, scope: Review) {
  const group = day.context.groups[0];
  if (group?.memberRef !== scope.memberRef || group.date !== scope.dates[0] || day.context.groups.length !== 1 || !scope.action || !group?.date || !group.complete || day.records.length !== group.items.length) return;
  const correction = scope.action === 'health_event.correct';
  if (correction && !/改(?:成|为)\s*\d+(?:\.\d+)?\s*(?:克|毫升|g|ml)[。！!\s]*$/iu.test(text)) return;
  const original = text.split(/改成|改为|改到/u)[0]!;
  const meal = original.match(/早餐|午餐|晚餐|早饭|午饭|晚饭|加餐|夜宵/u)?.[0]?.replace('饭','餐');
  const foods = group.items.flatMap(item => names(item.details)).filter(name => original.includes(name));
  // Reject any unmatched qualifier, second instruction or unfamiliar food.
  const foodNames = [...new Set(foods)].sort((a,b) => b.length - a.length);
  const rest = foodNames.reduce((value,name) => value.replace(name,''),original)
    .replace(relative,'').replace(/早[餐饭]|午[餐饭]|晚[餐饭]|加餐|夜宵/u,'')
    .replace(/^(?:请)?(?:帮我)?(?:把|将)?/u,'')
    .replace(/撤回|撤销|删掉|删除|去掉|取消记录/u,'')
    .replace(/那条|这条|整条|整顿|整餐|那顿|这顿|记录|我的|本人|的|[。！!\s]/gu,'');
  if (rest || (!meal && !foods.length) || (correction && foodNames.length !== 1)) return;
  const matches = group.items.filter(item => {
    if (meal && dietSummaryParts(item.details).meal.replace('饭','餐') !== meal) return false;
    return foods.every(name => names(item.details).includes(name));
  });
  if (matches.length !== 1) return;
  const match = matches[0]!, row = day.records.find(r => r.eventRef === match.eventRef);
  if (!row || row.shared || !match.details || !dietSummaryParts(match.details).complete) return;
  if (correction && names(match.details).filter(name => name === foodNames[0]).length !== 1) return;
  // Removing a single food must never delete its whole meal.
  if (scope.action === 'health_event.retract' && foodNames.length < names(match.details).length &&
      (!meal || foods.length > 0 && !/这条|那条|整条|整顿|整餐|这顿|那顿/u.test(text))) return;
  const edit: Edit = { action: scope.action, targetRef: 'target-' + match.eventRef, expectedVersion: row.version,
    memberRef: group.memberRef, date: group.date, details: match.details };
  return { edit, eventId: row.eventId };
}

export function matchesDietEdit(edit: Edit, proposals: ActionProposal[], source: string | undefined, text: string) {
  const p = proposals[0];
  if (proposals.length !== 1 || !p || !source || p.sourceRefs.length !== 1 || p.sourceRefs[0] !== source || p.action !== edit.action ||
      p.payload.target.targetRef !== edit.targetRef || p.payload.target.expectedVersion !== edit.expectedVersion) return false;
  if (p.action === 'health_event.retract') return true;
  const change = p.payload.replace;
  if (change.relatedMemberRefs || change.eventState || change.occurredAt || !change.details) return false;
  const before = structuredClone(edit.details);
  if (!before || typeof before !== 'object' || Array.isArray(before)) return false;
  const amount = /改(?:成|为)\s*(\d+(?:\.\d+)?)\s*(克|毫升|g|ml)[。！!\s]*$/iu.exec(text);
  if (!amount || Number(amount[1]) <= 0) return false;
  const unit = (value: string) => value.toLowerCase().replace('毫升','ml').replace('克','g');
  const replacement = unit(amount[2]!);
  // Construct the only acceptable change from the stored meal and explicit quantity.
  const foods = typeof before.food === 'string' ? [before] : dietFoodItems(before);
  for (const food of foods) {
    if (!food || typeof food !== 'object' || Array.isArray(food)) continue;
    const item = food as Record<string,unknown>;
    const name = dietFoodName(item);
    if (typeof name !== 'string' || !text.includes(name)) continue;
    if (item.estimatedGrams != null || item.amountText != null || item.grams != null ||
        item.consumedGrams != null || item.nutritionBasis === 'consumed' ||
        (item.nutritionLabel && typeof item.nutritionLabel === 'object' && 'basis' in item.nutritionLabel && item.nutritionLabel.basis === 'consumed')) return false;
    if (typeof item.amount === 'number' && typeof item.unit === 'string' && unit(item.unit) === replacement) {
      item.amount = Number(amount[1]);
    } else if (typeof item.amount === 'string' && !item.unit) {
      const old = /^\d+(?:\.\d+)?\s*(克|毫升|g|ml)$/iu.exec(item.amount);
      if (!old || unit(old[1]!) !== replacement) return false;
      item.amount = amount[1]! + old[1]!;
    } else return false;
    return fingerprint(before) !== fingerprint(edit.details) && fingerprint(before) === fingerprint(change.details);
  }
  return false;
}

export function renderDietLedger(context: DailyDietContext, summary: NutritionSummary, members: ModelTurnRequest['members'],
  records: DietDay['records'] = [], detail = false, sourceDates = false): string {
  const lines: string[] = [];
  if (sourceDates) lines.push('按吃饭日期列账。来源日期是记录所依据的消息发送日，不能凭它确认原照片的拍摄时间。');
  for (const [index,group] of context.groups.entries()) {
    const totals = summary.groups[index]!;
    const title = [members.find(m => m.memberRef === group.memberRef)?.label, group.date ?? '日期待核实'].join(' · ');
    const total = totals.daily?.nutrients.energyKcal.value;
    lines.push(title);
    if (!group.items.length) {
      lines.push(group.complete ? '这天没有有效饮食记录。' : '没有查到能确定日期的饮食记录。');
      continue;
    }
    const counted: number[] = [], questionable: number[] = [];
    for (const item of group.items) {
      const estimate = totals.estimates.find(e => e.eventRef === item.eventRef);
      const kcal = estimate?.energyKcal;
      const missingEnergy = estimate?.foodItems?.some(food => food.energyKcal == null);
      const reported = summarizeDietDetails(item.details).slice(0,200) || '份量待核实';
      const check = item.checkOnly;
      const sourceDay = sourceDates ? records.find(row => row.eventRef === item.eventRef)?.sourceDate : undefined;
      if (kcal != null) { counted.push(kcal); if (check) questionable.push(kcal); }
      lines.push('• ' + reported + (kcal == null ? '，热量待估' : (missingEnergy ? '，已估部分约 ' : '，约 ') + kcal + ' 千卡') + (sourceDates ? '，来源消息 ' + (sourceDay ?? '日期未知') : '') + (check ? '（来源仅为确认追问，可能多记）' : ''));
      if ((detail || item.isCurrent) && estimate?.foodItems) {
        for (const part of estimate.foodItems) {
          const source = { label:'包装标签', provider:'食物库', model:'模型粗估', unknown:'未估算' }[part.source];
          lines.push('  ' + part.name + (part.amount ?? '') + '，' + (part.energyKcal == null ? '热量未知' : part.energyKcal + ' 千卡') + '（' + source + '）');
        }
      } else if (detail && kcal != null && names(item.details).length > 1) {
        lines.push('这条只保存了整餐估值，不能据此拆出每种食物的热量。');
      }
    }
    if (!group.complete) lines.push('部分记录的日期、份量或明细不完整，以下只算能核实的部分。');
    if (total != null) {
      const equation = counted.length > 1 ? counted.join(' + ') + ' = ' : '';
      lines.push((totals.daily?.partial ? '已估部分合计约 ' : '已记录合计约 ') + equation + total + ' 千卡。');
      if (questionable.length && counted.length > questionable.length) {
        const other = Math.round((total - questionable.reduce((a,b) => a+b,0))*10)/10;
        lines.push('如果不算上面标出的可疑记录，其余已估部分约 ' + other + ' 千卡。可疑记录尚未撤回。');
      }
    } else lines.push('现有资料不足以核算当天热量。');
    const n = totals.daily?.nutrients;
    if (n && [n.proteinGrams,n.carbohydrateGrams,n.fatGrams].some(value => value.value != null)) {
      lines.push((totals.daily?.partial ? '已知部分' : '') + [['蛋白质', n.proteinGrams.value], ['碳水', n.carbohydrateGrams.value], ['脂肪', n.fatGrams.value]]
        .map(([label,value]) => label + (value == null ? '待估' : '约 ' + value + ' 克')).join('，') + '。');
    }
  }
  if (lines.join('\n').length <= 15000) return lines.join('\n');
  const compact = lines.filter(line => !/^(?: {2}|• |这条)/u.test(line));
  compact.push('明细过长，已省略逐项列表，请分天核对。');
  return compact.join('\n').slice(0,15000);
}
