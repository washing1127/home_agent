import { expect, test } from 'vitest';
import type { DailyDietRecord } from '../src/health-insights/daily-diet-context';

async function moduleUnderTest() {
  const path = '../src/health-insights/daily-diet-context';
  const result = await import(path).catch(() => undefined) as typeof import('../src/health-insights/daily-diet-context') | undefined;
  expect(result, 'daily diet context must be implemented').toBeDefined();
  return result!;
}
const record = (eventId: string, changes: Partial<DailyDietRecord> = {}): DailyDietRecord => ({
  eventId, householdId: 'home', memberId: 'alice', memberCount: 1, eventKind: 'diet', eventState: 'occurred', confirmationStatus: 'effective', superseded: false,
  occurredAt: '2026-10-26T23:30:00Z', originalTimeExpression: '早餐', sourceMessageCreatedAt: '2026-10-26T23:31:00Z', timezone: 'Asia/Shanghai',
  details: { food: '虚构粥', amount: '一碗' }, personalDetails: null, personalStatus: null, currentVersion: 1, ...changes,
});
const request = { householdId: 'home', currentEventIds: ['current'], memberRefs: { 'member-1': 'alice', 'member-2': 'bob' } };

test('daily scope uses stored instants and original message dates rather than the current clock', async () => {
  const { resolveDietScopeDate } = await moduleUnderTest();
  expect(resolveDietScopeDate(record('a'))).toBe('2026-10-27');
  expect(resolveDietScopeDate(record('a', { occurredAt: null, originalTimeExpression: '昨天午餐' }))).toBe('2026-10-26');
  expect(resolveDietScopeDate(record('a', { occurredAt: null, originalTimeExpression: '前天' }))).toBe('2026-10-25');
  expect(resolveDietScopeDate(record('a', { occurredAt: null, originalTimeExpression: '午餐' }))).toBe('2026-10-27');
  expect(resolveDietScopeDate(record('a', { occurredAt: null, originalTimeExpression: '今天或昨天' }))).toBeNull();
  expect(resolveDietScopeDate(record('a', { timezone: 'Invalid/Timezone' }))).toBeNull();
});

test('only the same household, subject and local day contribute and current entries are deduplicated', async () => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const current = record('current');
  const value = buildDailyDietContext(request, [current], [current, record('breakfast'), record('other', { memberId: 'bob' }), record('foreign', { householdId: 'foreign' }), record('before', { occurredAt: '2026-10-26T15:59:59Z' }), record('after', { occurredAt: '2026-10-27T16:00:00Z' }), record('plan', { eventState: 'planned' }), record('pending', { confirmationStatus: 'pending_confirmation' }), record('withdrawn', { confirmationStatus: 'withdrawn' }), record('replaced', { superseded: true })]);
  expect(value.groups).toHaveLength(1);
  expect(value.groups[0]).toMatchObject({ memberRef: 'member-1', date: '2026-10-27', timezone: 'Asia/Shanghai', complete: true });
  expect(value.groups[0]!.items).toHaveLength(2);
  expect(value.groups[0]!.items.filter(item => item.isCurrent)).toHaveLength(1);
});

test('shared meals use only personal intake and distinct references for each member', async () => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const alice = record('current', { memberCount: 2, details: { food: '整锅虚构粥', amount: '十碗' }, personalDetails: { food: '虚构粥', amount: '半碗' }, personalStatus: 'effective' });
  const bob = record('current', { memberCount: 2, memberId: 'bob', details: { food: '整锅虚构粥', amount: '十碗' } });
  const value = buildDailyDietContext(request, [alice, bob], [alice, bob]);
  expect(value.groups).toHaveLength(2);
  expect(value.groups[0]!.items[0]).toMatchObject({ details: { food: '虚构粥', amount: '半碗' }, intakeStatus: 'reported' });
  expect(value.groups[1]).toMatchObject({ complete: false, items: [{ details: null, intakeStatus: 'unknown', isCurrent: true }] });
  expect(value.groups[0]!.items[0]!.eventRef).not.toBe(value.groups[1]!.items[0]!.eventRef);
  expect(JSON.stringify(value)).not.toContain('十碗');
});

test('unknown current dates still permit a meal estimate but cannot claim a daily total', async () => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const current = record('current', { occurredAt: null, originalTimeExpression: '某天午餐', details: { food: '虚构粥' } });
  const value = buildDailyDietContext(request, [current], [record('other-day')]);
  expect(value.groups[0]).toMatchObject({ date: null, complete: false, items: [{ isCurrent: true, intakeStatus: 'reported' }] });
  expect(value.groups[0]!.items).toHaveLength(1);
  expect(value.groups[0]!.coverageNotes.length).toBeGreaterThan(0);
});

test('record limits preserve current meals and explicitly mark incomplete coverage', async () => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const current = record('current');
  const value = buildDailyDietContext(request, [current], [record('first'), record('second'), current], { maxItemsPerGroup: 2 });
  expect(value.groups[0]).toMatchObject({ complete: false });
  expect(value.groups[0]!.items).toHaveLength(2);
  expect(value.groups[0]!.items.some(item => item.isCurrent)).toBe(true);
  expect(value.groups[0]!.coverageNotes.join('')).toContain('上限');
});

test('unknown historical dates and missing personal servings are not silently presented as complete', async () => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const value = buildDailyDietContext(request, [record('current')], [record('unknown', { occurredAt: null, originalTimeExpression: '某天' })]);
  expect(value.groups[0]).toMatchObject({ complete: false });
  expect(value.groups[0]!.items).toHaveLength(1);
  expect(value.groups[0]!.coverageNotes.join('')).toContain('日期');
});

test('the same day follows daylight saving boundaries in the event timezone', async () => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const current = record('current', { timezone: 'America/New_York', occurredAt: '2026-11-01T05:30:00Z' });
  const value = buildDailyDietContext(request, [current], [record('repeat-hour', { occurredAt: '2026-11-01T06:30:00Z' }), record('last-minute', { occurredAt: '2026-11-02T04:59:59Z' }), record('next-day', { occurredAt: '2026-11-02T05:00:00Z' })]);
  expect(value.groups[0]).toMatchObject({ date: '2026-11-01', timezone: 'America/New_York', complete: true });
  expect(value.groups[0]!.items).toHaveLength(3);
});

test.each([{ value: 4, unit: '个', food: '虚构食物' }, { food: '虚构食物', amount: { value: 150, unit: '克' } }, { food: '虚构食物', quantity: { value: 2, unit: '份' } }])('structured quantities count as reported portions: %j', async details => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const value = buildDailyDietContext(request, [record('current', { details })], []);
  expect(value.groups[0]).toMatchObject({ complete: true, items: [{ intakeStatus: 'reported' }] });
});

test('named foods without weights remain estimated rather than being erased from a meal', async () => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const value = buildDailyDietContext(request, [record('current', { details: { foods: [{ name: '虚构主食', amount: '一碗' }, { name: '虚构配菜' }] } })], []);
  expect(value.groups[0]).toMatchObject({ complete: true, items: [{ intakeStatus: 'reported' }] });
  expect(value.groups[0]!.coverageNotes.join('')).toContain('估算克重不是用户报告的事实');
});

test('all current meals reserve capacity before history from another member can fill the total limit', async () => {
  const { buildDailyDietContext } = await moduleUnderTest();
  const current = [record('current'), record('bob-a', { memberId: 'bob' }), record('bob-b', { memberId: 'bob' })];
  const value = buildDailyDietContext({ ...request, currentEventIds: ['current', 'bob-a', 'bob-b'] }, current, [record('history-a'), record('history-b')], { maxTotalItems: 3 });
  expect(value.groups.flatMap(group => group.items).filter(item => item.isCurrent)).toHaveLength(3);
  expect(value.groups[0]!.complete).toBe(false);
});

test('a range spanning multiple local days cannot be assigned entirely to the starting day', async () => {
  const { resolveDietScopeDate } = await moduleUnderTest();
  expect(resolveDietScopeDate(record('range', { timePrecision: 'range', occurredAt: '2026-10-26T12:00:00Z', occurredEndAt: '2026-10-27T04:00:00Z' }))).toBeNull();
  expect(resolveDietScopeDate(record('range', { timePrecision: 'range', occurredAt: '2026-10-26T12:00:00Z', occurredEndAt: '2026-10-26T15:00:00Z' }))).toBe('2026-10-26');
});

test('bare dayparts use the original message local date unless its text says otherwise',async()=>{
 const {resolveDietScopeDate}=await moduleUnderTest();
 for(const expression of ['中午','早上','晚餐','晚上18:30']){
  expect(resolveDietScopeDate(record('x',{occurredAt:null,originalTimeExpression:expression,sourceMessageCreatedAt:'2026-10-26T16:01:00Z',sourceMessageText:'中午吃了一碗饭'}))).toBe('2026-10-27');
 }
 for(const text of ['昨天中午吃了饭','前几天中午吃了饭','上周午餐吃了饭','10月20日中午吃了饭']){
  expect(resolveDietScopeDate(record('x',{occurredAt:null,originalTimeExpression:'中午',sourceMessageText:text}))).toBeNull();
 }
 expect(resolveDietScopeDate(record('x',{occurredAt:null,originalTimeExpression:'中午',sourceMessageCreatedAt:null}))).toBeNull();
});

test('decimal food amounts are not mistaken for historical date qualifiers',async()=>{
 const {resolveDietScopeDate}=await moduleUnderTest();
 for(const text of ['中午吃了0.5碗米饭','中午吃了1.5份菜，下午体重75.3公斤']){
  expect(resolveDietScopeDate(record('x',{occurredAt:null,originalTimeExpression:'中午',sourceMessageCreatedAt:'2026-10-26T16:01:00Z',sourceMessageText:text}))).toBe('2026-10-27');
 }
});

test('explicitly unknown original dates override an extracted bare daypart',async()=>{
 const {resolveDietScopeDate}=await moduleUnderTest();
 for(const text of ['午餐吃了饭，日期记不清了','不知道哪天的午餐吃了饭','午餐日期不详']){
  expect(resolveDietScopeDate(record('x',{occurredAt:null,originalTimeExpression:'午餐',sourceMessageCreatedAt:'2026-10-26T16:01:00Z',sourceMessageText:text}))).toBeNull();
 }
});

test('compact receipt replacement requires every current event and member to remain represented',async()=>{
 const {buildDailyDietContext}=await moduleUnderTest();
 expect(buildDailyDietContext(request,[record('current')],[]).currentEntriesComplete).toBe(true);
 expect(buildDailyDietContext(request,[],[]).currentEntriesComplete).toBe(false);
 expect(buildDailyDietContext({...request,currentEventIds:['current','missing']},[record('current')],[]).currentEntriesComplete).toBe(false);
 expect(buildDailyDietContext(request,[record('current',{memberCount:2})],[]).currentEntriesComplete).toBe(false);
 const rows=[record('current'),record('second',{memberId:'bob'})];
 expect(buildDailyDietContext({...request,currentEventIds:['current','second']},rows,[],{maxGroups:1}).currentEntriesComplete).toBe(false);
});

test.each([
 ['今早','2027-01-01'],['今晨','2027-01-01'],['今晚','2027-01-01'],
 ['昨早','2026-12-31'],['昨晨','2026-12-31'],['昨晚','2026-12-31'],['前晚','2026-12-30'],
 ['昨天清晨','2026-12-31'],['今早8:30','2027-01-01'],['今早上','2027-01-01'],['昨晚上','2026-12-31'],
])('relative daypart %s uses the source local calendar date, including year rollover',async(expression,expected)=>{
 const {resolveDietScopeDate}=await moduleUnderTest();
 expect(resolveDietScopeDate(record('fictional',{occurredAt:null,originalTimeExpression:expression,sourceMessageCreatedAt:'2026-12-31T16:30:00Z'}))).toBe(expected);
});

test('compact relative dates preserve local anchoring and reject ambiguous or lost source qualifiers',async()=>{
 const {resolveDietScopeDate}=await moduleUnderTest();
 expect(resolveDietScopeDate(record('fictional',{occurredAt:null,originalTimeExpression:'昨晚',sourceMessageCreatedAt:'2026-03-01T02:00:00Z',timezone:'America/New_York'}))).toBe('2026-02-27');
 expect(resolveDietScopeDate(record('fictional',{occurredAt:null,originalTimeExpression:'昨晚',sourceMessageCreatedAt:'2024-03-01T03:00:00Z'}))).toBe('2024-02-29');
 for(const expression of ['昨晚或今早','昨晚到今早','前几晚','今早以前'])expect(resolveDietScopeDate(record('fictional',{occurredAt:null,originalTimeExpression:expression}))).toBeNull();
 for(const source of ['昨晚吃了虚构餐','前晚吃了虚构餐'])expect(resolveDietScopeDate(record('fictional',{occurredAt:null,originalTimeExpression:'晚餐',sourceMessageText:source}))).toBeNull();
});

test('several dates in one source message remain separate daily scopes with their own history',async()=>{
 const {buildDailyDietContext}=await moduleUnderTest();
 const common={occurredAt:null,sourceMessageCreatedAt:'2027-01-01T03:00:00Z',sourceMessageText:'昨晚虚构饮品，今早虚构早餐'};
 const current=[record('yesterday',{...common,originalTimeExpression:'昨晚'}),record('today',{...common,originalTimeExpression:'今早'})];
 const value=buildDailyDietContext({...request,currentEventIds:['yesterday','today']},current,[record('history-yesterday',{occurredAt:'2026-12-31T04:00:00Z'}),record('history-today',{occurredAt:'2027-01-01T01:00:00Z'})]);
 expect(value.groups.map(group=>group.date)).toEqual(['2026-12-31','2027-01-01']);
 expect(value.groups.map(group=>group.items.length)).toEqual([2,2]);
 expect(value.groups.every(group=>group.items.filter(item=>item.isCurrent).length===1)).toBe(true);
 expect(value.currentEntriesComplete).toBe(true);
});

test('unknown dates never combine distinct current events into a single meal',async()=>{
 const {buildDailyDietContext}=await moduleUnderTest();
 const current=[record('unknown-a',{occurredAt:null,originalTimeExpression:'某天早餐'}),record('unknown-b',{occurredAt:null,originalTimeExpression:'另一天晚餐'})];
 const value=buildDailyDietContext({...request,currentEventIds:['unknown-a','unknown-b']},current,[...current,record('unknown-history',{occurredAt:null,originalTimeExpression:'某天'})]);
 expect(value.groups).toHaveLength(2);
 expect(value.groups.every(group=>group.date===null&&group.complete===false&&group.items.length===1&&group.items[0]!.isCurrent)).toBe(true);
 expect(value.currentEntriesComplete).toBe(true);
 const limited=buildDailyDietContext({...request,currentEventIds:['unknown-a','unknown-b']},current,[],{maxGroups:1});
 expect(limited.currentEntriesComplete).toBe(false);
 expect(limited.groups).toHaveLength(1);
});

test('an initial event keeps its explicit relative day when the model absolute timestamp conflicts',async()=>{
 const {resolveDietScopeDate}=await moduleUnderTest();
 const source='2026-10-28T02:33:00Z';
 expect(resolveDietScopeDate(record('fictional',{originalTimeExpression:'昨晚',sourceMessageCreatedAt:source,occurredAt:'2026-10-28T00:00:00Z',timePrecision:'day'}))).toBe('2026-10-27');
 expect(resolveDietScopeDate(record('fictional',{originalTimeExpression:'今早',sourceMessageCreatedAt:source,occurredAt:'2026-10-27T00:00:00Z',timePrecision:'instant'}))).toBe('2026-10-28');
 expect(resolveDietScopeDate(record('fictional',{originalTimeExpression:'昨天早餐',sourceMessageCreatedAt:'2027-01-01T00:30:00Z',occurredAt:'2027-01-01T00:00:00Z',timezone:'America/New_York'}))).toBe('2026-12-30');
});

test('absolute times remain authoritative without a reliable initial source or after correction',async()=>{
 const {resolveDietScopeDate}=await moduleUnderTest();
 const base=record('fictional',{originalTimeExpression:'昨晚',sourceMessageCreatedAt:'2026-10-28T02:33:00Z',occurredAt:'2026-10-28T00:00:00Z'});
 expect(resolveDietScopeDate({...base,sourceMessageCreatedAt:null})).toBe('2026-10-28');
 expect(resolveDietScopeDate({...base,sourceMessageCreatedAt:'not-a-date'})).toBe('2026-10-28');
 expect(resolveDietScopeDate({...base,currentVersion:2})).toBe('2026-10-28');
 expect(resolveDietScopeDate({...base,personalVersion:1})).toBe('2026-10-28');
 expect(resolveDietScopeDate({...base,personalVersion:2})).toBe('2026-10-28');
 const {currentVersion:removed,...legacy}=base;void removed;
 expect(resolveDietScopeDate(legacy)).toBe('2026-10-28');
 expect(resolveDietScopeDate({...base,originalTimeExpression:'2026年10月28日'})).toBe('2026-10-28');
 expect(resolveDietScopeDate({...base,timePrecision:'range',occurredEndAt:'2026-10-29T00:00:00Z'})).toBeNull();
});

test.each([
 {meal:'加餐',items:[{name:'虚构蛋白粉',amount:30,unit:'克'},{name:'虚构水果',amountText:'一根',sizeText:'中等大小'}]},
 {meal:'加餐',items:[{name:'虚构酸奶',amount:120,unit:'克'},{name:'虚构坚果',sizeText:'一小把'}]},
 {meal:'午餐',items:[{name:'虚构蔬菜',portion:'照片中一小碟'},{name:'虚构米饭',sizeText:'小碗'}]},
])('reported meals with informal portions remain available for assumption-based estimates: %j',async details=>{
 const {buildDailyDietContext}=await moduleUnderTest();
 const value=buildDailyDietContext(request,[record('current',{details})],[]);
 expect(value.groups[0]).toMatchObject({complete:true,items:[{intakeStatus:'reported',details}]});
 expect(value.currentEntriesComplete).toBe(true);
});

test('a missing weight for one named food does not erase the other reported foods',async()=>{
 const {buildDailyDietContext}=await moduleUnderTest();
 const details={items:[{name:'虚构豆腐',amount:100,unit:'克'},{name:'虚构配菜'}]};
 const value=buildDailyDietContext(request,[record('current',{details})],[]);
 expect(value.groups[0]!.items[0]).toMatchObject({intakeStatus:'reported',details});
 expect(value.groups[0]!.coverageNotes.join('')).toContain('估算');
});

test('unresolved consumed portions cannot be mistaken for the served portion',async()=>{
 const {buildDailyDietContext}=await moduleUnderTest();
 for(const details of [
  {food:'虚构整盘饭',amount:500,unit:'克',actualAmount:'不知道吃了多少'},
  {items:[{name:'虚构饭',amount:200,unit:'克',consumedFraction:'未知'}]},
  {food:'虚构餐',amount:{value:300,unit:'克',actualIntake:'部分，未确认'}},
 ]){
  const value=buildDailyDietContext(request,[record('current',{details})],[]);
  expect(value.groups[0]).toMatchObject({complete:false,items:[{intakeStatus:'unknown'}]});
 }
});

test('missing food identity and truncated details stay unknown despite numeric metadata',async()=>{
 const {buildDailyDietContext}=await moduleUnderTest();
 for(const details of [null,{meal:'午餐'},{amount:100,unit:'克'},{items:[]}]){
  const value=buildDailyDietContext(request,[record('current',{details})],[]);
  expect(value.groups[0]!.items[0]!.intakeStatus).toBe('unknown');
 }
 const truncated=buildDailyDietContext(request,[record('current',{detailsTruncated:true,details:null})],[]);
 expect(truncated.groups[0]).toMatchObject({complete:false,items:[{intakeStatus:'unknown'}]});
});

test('confirmed photo meal items can be estimated while their reported details remain unchanged',async()=>{
 const {buildDailyDietContext}=await moduleUnderTest();
 const details={meal:'午餐',items:[{name:'虚构炒蛋'},{name:'虚构粗粮饭'}],notes:'用户确认照片是本人今天午餐；份量来自照片'};
 const row=record('current',{details});
 const value=buildDailyDietContext(request,[row],[]);
 expect(value.groups[0]!.items[0]).toMatchObject({intakeStatus:'reported',details});
 expect(value.groups[0]!.coverageNotes.join('')).toContain('估算');
 expect(row.details).toEqual(details);
 expect(JSON.stringify(value.groups[0]!.items[0]!.details)).not.toContain('grams');
});
