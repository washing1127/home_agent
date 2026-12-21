import type { JsonValue } from '../../../contracts/src/common';
import { fingerprint } from '../ports/context';
import { dietFoodItems, dietFoodName } from '../nutrition/food-fields';
import { hasUnresolvedIntake } from '../nutrition/intake-qualifiers';

export type DailyDietContextInput = { householdId: string; currentEventIds: readonly string[]; memberRefs: Readonly<Record<string, string>> };
/** reported means personal consumption is established, not that its weight is exact. */
export type DailyDietItem = { eventRef: string; isCurrent: boolean; checkOnly?: true; details: JsonValue; intakeStatus: 'reported' | 'unknown' };
export type DailyDietGroup = { memberRef: string; date: string | null; timezone: string; complete: boolean; items: DailyDietItem[]; coverageNotes: string[] };
export type DailyDietContext = { currentEntriesComplete?:boolean; groups: DailyDietGroup[]; coverageNotes: string[] };
/** A persisted event projected once per related member, without assigning shared food to that member. */
export type DailyDietRecord = {
  eventId: string; householdId: string; memberId: string; memberCount: number;
  eventKind: string; eventState: string; confirmationStatus: string; superseded: boolean;
  occurredAt: string | null; originalTimeExpression: string | null; sourceMessageCreatedAt: string | null; sourceMessageText?: string | null; timezone: string;
  occurredEndAt?: string | null; timePrecision?: string;
  details: JsonValue; personalDetails: JsonValue; personalStatus: string | null; currentVersion: number;
  personalVersion?: number | null;
  detailsTruncated?: boolean;
};
export function dietEventRef(row: DailyDietRecord) {
  return `diet-${fingerprint({ eventId: row.eventId, memberId: row.memberId, version: row.currentVersion, personalVersion: row.personalVersion ?? null }).slice(0, 24)}`;
}
export type DietDay = {
  context: DailyDietContext;
  records: { eventId: string; eventRef: string; version: number; shared: boolean; sourceDate: string | null }[];
};
export type DailyDietContextLimits = { maxGroups: number; maxItemsPerGroup: number; maxTotalItems: number; maxItemBytes: number };
export const DAILY_DIET_CONTEXT_LIMITS: Readonly<DailyDietContextLimits> = Object.freeze({ maxGroups: 32, maxItemsPerGroup: 100, maxTotalItems: 128, maxItemBytes: 8_000 });

export function localDate(instant: string, timezone: string): string | null {
  try {
    const date = new Date(instant);
    if (!Number.isFinite(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const get = (type: string) => parts.find(part => part.type === type)?.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch { return null; }
}

/** Resolve a scope only; never changes the stored health-event time or consults the wall clock. */
export function resolveDietScopeDate(input: Pick<DailyDietRecord, 'occurredAt' | 'occurredEndAt' | 'timePrecision' | 'originalTimeExpression' | 'sourceMessageCreatedAt' | 'sourceMessageText' | 'timezone'> & Partial<Pick<DailyDietRecord, 'currentVersion' | 'personalVersion'>>): string | null {
  const expression = (input.originalTimeExpression?.replace(/\s+/gu, '') ?? '')
    .replace(/^(今|昨)(早上?|晨|晚上?)/u, (_match, day:string, part:string) => `${day === '今' ? '今天' : '昨天'}${part.startsWith('晚') ? '晚上' : '早上'}`)
    .replace(/^前晚上?/u, '前天晚上');
  const match = /^(今天|今日|昨天|昨日|前天)(?:的)?(?:(?:早上|清晨|上午|中午|下午|晚上|夜间|凌晨|早餐|午餐|晚餐|夜宵|加餐|早饭|午饭|晚饭|早|午|晚))?(?:\d{1,2}(?::\d{2}|：\d{2}|点(?:\d{1,2}分)?))?$/u.exec(expression);
  const anchor = input.sourceMessageCreatedAt ? localDate(input.sourceMessageCreatedAt, input.timezone) : null;
  const dayOffset = match?.[1] === '前天' ? 2 : ['昨天', '昨日'].includes(match?.[1] ?? '') ? 1 : 0;
  const relativeDate = match && anchor ? new Date(Date.parse(`${anchor}T12:00:00Z`) - dayOffset * 86_400_000).toISOString().slice(0, 10) : null;
  if (input.occurredAt) {
    const start = localDate(input.occurredAt, input.timezone);
    if (input.timePrecision === 'range' && (!input.occurredEndAt || localDate(input.occurredEndAt, input.timezone) !== start)) return null;
    // Initial model-inferred timestamps cannot move an explicit relative day.
    // Corrected events retain their absolute time: the source anchor here is the
    // original statement, not the later correction message.
    if (input.currentVersion === 1 && input.personalVersion == null && relativeDate) return relativeDate;
    return start;
  }
  const bare = /^(?:早上|清晨|上午|中午|下午|晚上|夜间|凌晨|早餐|午餐|晚餐|夜宵|加餐|早饭|午饭|晚饭)(?:\d{1,2}(?::\d{2}|：\d{2}|点(?:\d{1,2}分)?))?$/u.test(expression);
  if(bare){
    const source=input.sourceMessageText??'';
    // An extractor may have omitted a day qualifier; do not override explicit history.
    if(/哪天|哪一天|什么时候|日期.{0,6}(?:不详|不明|不确定|记不清|忘|不记得)/u.test(source))return null;
    if(/昨天|昨日|昨[早晨晚]|前晚|前天|大前天|明天|后天|上周|上星期|上个月|去年|前几天|之前|那天|某天|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,4}[年月日]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/]\d{1,2}/u.test(source))return null;
    return input.sourceMessageCreatedAt?localDate(input.sourceMessageCreatedAt,input.timezone):null;
  }
  return relativeDate;
}

const eligible = (row: DailyDietRecord) => row.eventKind === 'diet' && row.eventState === 'occurred' && row.confirmationStatus === 'effective' && !row.superseded;
const keyOf = (row: DailyDietRecord) => `${row.eventId}:${row.memberId}`;
// Missing dates are not evidence that two distinct events happened together.
const scopeKey = (memberId: string, date: string | null, timezone: string, eventId: string) => JSON.stringify([memberId, date, timezone, date === null ? eventId : null]);
const portionKeys = new Set(['amount', 'quantity', 'grams', 'consumedGrams', 'consumedFraction', 'portion', 'serving', 'servings', 'actualAmount', 'actualIntake', '份量', '数量', '重量', '实际摄入']);
function hasPortion(value: JsonValue, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 8) return false;
  if (Array.isArray(value)) return value.length > 0 && value.every(item => hasPortion(item, depth + 1));
  if (typeof value.value === 'number' && Number.isFinite(value.value) && value.value >= 0 && typeof value.unit === 'string' && value.unit.trim()) return true;
  return Object.entries(value).some(([key, child]) => (portionKeys.has(key) && ((typeof child === 'number' && Number.isFinite(child) && child >= 0) || (typeof child === 'string' && child.trim().length > 0))) || hasPortion(child, depth + 1));
}

/** Named food in an effective personal report can be estimated without inventing reported grams. */
function hasReportedFood(value: JsonValue): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value) || hasUnresolvedIntake(value)) return false;
  const items = dietFoodItems(value);
  return items.length > 0 && items.every(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const name = dietFoodName(item as Record<string, unknown>);
    return typeof name === 'string' && name.trim().length > 0;
  });
}

/** Deterministic selection from persisted records, independent from ranked/budgeted LLM retrieval. */
export function buildDailyDietContext(input: DailyDietContextInput, currentRows: readonly DailyDietRecord[], historyRows: readonly DailyDietRecord[], options: Partial<DailyDietContextLimits> & { readTruncated?: boolean; day?: { memberId: string; date: string; timezone: string } } = {}): DailyDietContext {
  const limits = { ...DAILY_DIET_CONTEXT_LIMITS, ...options };
  for (const key of Object.keys(DAILY_DIET_CONTEXT_LIMITS) as (keyof DailyDietContextLimits)[]) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > DAILY_DIET_CONTEXT_LIMITS[key]) throw new Error('DAILY_DIET_LIMIT_INVALID');
  }
  const currentIds = new Set(input.currentEventIds), refs = new Map(Object.entries(input.memberRefs).map(([ref, id]) => [id, ref]));
  const unique = new Map<string, DailyDietRecord>();
  for (const row of [...currentRows, ...historyRows]) {
    if (row.householdId !== input.householdId || !refs.has(row.memberId)) continue;
    const prior = unique.get(keyOf(row));
    if (!prior || row.currentVersion > prior.currentVersion || (row.currentVersion === prior.currentVersion && (row.personalVersion ?? 0) > (prior.personalVersion ?? 0))) unique.set(keyOf(row), row);
  }
  const rows = [...unique.values()].filter(eligible), current = rows.filter(row => currentIds.has(row.eventId));
  const scopes = new Map<string, { memberId: string; date: string | null; timezone: string; eventId: string }>();
  for (const row of current) {
    const date = resolveDietScopeDate(row);
    scopes.set(scopeKey(row.memberId, date, row.timezone, row.eventId), { memberId: row.memberId, date, timezone: row.timezone, eventId: row.eventId });
  }
  if (options.day && refs.has(options.day.memberId)) {
    const day = options.day;
    scopes.set(scopeKey(day.memberId,day.date,day.timezone,''), { ...day, eventId: '' });
  }
  const result: DailyDietContext = { groups: [], coverageNotes: [] };
  if (scopes.size > limits.maxGroups) result.coverageNotes.push('主体或日期分组超过读取上限，部分本轮饮食未纳入估算。');
  if ([...currentIds].some(id => !current.some(row => row.eventId === id))) result.coverageNotes.push('部分本轮记录无法确认属于当前有效饮食范围，未纳入估算。');
  const selectedScopes = [...scopes.values()].slice(0, limits.maxGroups);
  const dateInScope = (row: DailyDietRecord, scope: { timezone: string }) => row.occurredAt ? resolveDietScopeDate({ ...row, timezone: scope.timezone }) : row.timezone === scope.timezone ? resolveDietScopeDate(row) : null;
  let remainingCurrent = selectedScopes.reduce((sum, scope) => sum + current.filter(row => row.memberId === scope.memberId && (scope.date === null ? row.eventId === scope.eventId && row.timezone === scope.timezone && resolveDietScopeDate(row) === null : dateInScope(row, scope) === scope.date)).length, 0);
  let totalItems = 0;
  for (const scope of selectedScopes) {
    const group: DailyDietGroup = { memberRef: refs.get(scope.memberId)!, date: scope.date, timezone: scope.timezone, complete: true, items: [], coverageNotes: [] };
    const note = (message: string) => { group.complete = false; if (!group.coverageNotes.includes(message)) group.coverageNotes.push(message); };
    if (scope.date === null) note('本餐日期无法确定，可以估算本餐，不能计算当天累计。');
    if (options.readTruncated) note('饮食记录读取达到上限，当天累计可能不完整。');
    const selected: DailyDietRecord[] = [];
    for (const row of rows.filter(row => row.memberId === scope.memberId)) {
      // Instants can be projected into the requested timezone. A date-only relative
      // statement from another timezone has no exact instant; do not guess one.
      const date = dateInScope(row, scope);
      if (scope.date === null) {
        if (row.eventId === scope.eventId && currentIds.has(row.eventId) && row.timezone === scope.timezone && resolveDietScopeDate(row) === null) selected.push(row);
      } else if (date === scope.date) selected.push(row);
      else if (date === null) note('该成员另有日期未明确的饮食记录，未计入本日累计。');
    }
    selected.sort((a, b) => Number(currentIds.has(b.eventId)) - Number(currentIds.has(a.eventId)) || (a.occurredAt ?? a.sourceMessageCreatedAt ?? '').localeCompare(b.occurredAt ?? b.sourceMessageCreatedAt ?? '') || a.eventId.localeCompare(b.eventId));
    for (const row of selected) {
      const isCurrent = currentIds.has(row.eventId);
      if (isCurrent) remainingCurrent--;
      if (group.items.length >= limits.maxItemsPerGroup || totalItems >= limits.maxTotalItems || (!isCurrent && totalItems + remainingCurrent >= limits.maxTotalItems)) { note('饮食记录数量超过上下文上限，当天累计不完整。'); continue; }
      let details = row.memberCount > 1 ? row.personalStatus === 'effective' ? row.personalDetails : null : row.details;
      if (row.detailsTruncated) note('部分饮食明细超过读取上限，未提供残缺内容进行估算。');
      if (row.memberCount > 1 && details === null) note('共同饮食缺少该成员有效的个人摄入明细，不能把整餐份量计给该成员。');
      if (Buffer.byteLength(JSON.stringify(details), 'utf8') > limits.maxItemBytes) { details = null; note('部分饮食明细超过上下文上限，未提供残缺内容进行估算。'); }
      const intakeStatus = hasReportedFood(details) ? 'reported' : 'unknown';
      if (intakeStatus === 'unknown') note('部分饮食缺少可用的个人摄入或食物明细，不把整餐份量当成本人实际摄入。');
      else if (!hasPortion(details) && !group.coverageNotes.includes('部分食物份量需按常见大小或照片估算；估算克重不是用户报告的事实。')) group.coverageNotes.push('部分食物份量需按常见大小或照片估算；估算克重不是用户报告的事实。');
      const checkOnly = row.currentVersion === 1 && /^(?:有没有)?(?:记(?:录|下|上|好)?|保存|入档)(?:了吗|了没|没有|没|吗|了么)$/u.test(
        row.sourceMessageText?.replace(/[\s，,。？！?!]+/gu,'') ?? '');
      group.items.push({ eventRef: dietEventRef(row), isCurrent, ...(checkOnly ? {checkOnly:true} : {}), details: structuredClone(details), intakeStatus });
      totalItems++;
    }
    result.groups.push(group);
  }
  const visible=new Set(result.groups.flatMap(group=>group.items.filter(item=>item.isCurrent&&item.details!==null).map(item=>item.eventRef)));
  result.currentEntriesComplete=current.length>0&&[...currentIds].every(id=>current.some(row=>row.eventId===id))&&current.every(row=>
    current.filter(item=>item.eventId===row.eventId).length===row.memberCount&&visible.has(dietEventRef(row)));
  return result;
}
