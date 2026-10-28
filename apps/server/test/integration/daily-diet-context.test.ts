import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, fixtureId, type TestDatabaseContext } from '@home-health/test-support';
import { createKysely } from '../../../../packages/infrastructure/src/database/client';

let context: TestDatabaseContext, database: Database, sqlDatabase: ReturnType<typeof createKysely>;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); sqlDatabase = createKysely(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { await sqlDatabase.destroy(); await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });
async function reader() {
  const path = '../../../../packages/infrastructure/src/database/daily-diet-context-reader';
  const module = await import(path).catch(() => undefined) as typeof import('../../../../packages/infrastructure/src/database/daily-diet-context-reader') | undefined;
  expect(module, 'persisted daily diet reader must be implemented').toBeDefined();
  return module!.readDailyDietContext;
}
type Family = Awaited<ReturnType<typeof createFictionalHousehold>>;
async function meal(family: Family, memberId: string, changes: { at?: string | null; state?: string; status?: string; kind?: string; expression?: string; data?: unknown } = {}) {
  const id = fixtureId();
  await context.query(`INSERT INTO health_events(id,household_id,event_kind,event_schema_version,event_data_json,recorded_by_member_id,occurred_start_at,time_precision,original_time_expression,timezone,event_state,confirmation_status,statement_kind,current_revision_no,normalized_text) VALUES ($1,$2,$3,1,$4,$5,$6,'day',$7,'Asia/Shanghai',$8,$9,'family_report',1,'虚构饮食')`, [id, family.household.id, changes.kind ?? 'diet', JSON.stringify(changes.data ?? { food: '虚构米饭', amount: '一碗' }), family.operator.id, changes.at === undefined ? '2026-10-26T23:30:00Z' : changes.at, changes.expression ?? '今天早餐', changes.state ?? 'occurred', changes.status ?? 'effective']);
  await context.query(`INSERT INTO health_event_members(id,household_id,health_event_id,member_id,relation_kind) VALUES ($1,$2,$3,$4,'subject')`, [fixtureId(), family.household.id, id, memberId]);
  return id;
}

test('daily reads include every same-day member meal exactly once and exclude other households, subjects and inactive events', async () => {
  const read = await reader(), family = await createFictionalHousehold(database), foreign = await createFictionalHousehold(database);
  const current = await meal(family, family.subject.id), prior = await meal(family, family.subject.id, { at: '2026-10-26T16:00:00Z' });
  await meal(family, family.operator.id);
  const foreignId = await meal(foreign, foreign.subject.id);
  await meal(family, family.subject.id, { at: '2026-10-26T15:59:59Z' });
  await meal(family, family.subject.id, { at: '2026-10-27T16:00:00Z' });
  await meal(family, family.subject.id, { state: 'planned' });
  await meal(family, family.subject.id, { status: 'withdrawn' });
  await meal(family, family.subject.id, { status: 'pending_confirmation' });
  const replaced = await meal(family, family.subject.id);
  await context.query('UPDATE health_events SET superseded_by_event_id=$1 WHERE id=$2', [prior, replaced]);
  const value = await read(sqlDatabase, { householdId: family.household.id, currentEventIds: [current, current, foreignId], memberRefs: { 'member-1': family.subject.id, 'member-2': family.operator.id, 'foreign-member': foreign.subject.id } });
  expect(value.groups).toHaveLength(1);
  expect(value.groups[0]).toMatchObject({ memberRef: 'member-1', date: '2026-10-27', complete: true });
  expect(value.groups[0]!.items).toHaveLength(2);
  expect(value.groups[0]!.items.filter(item => item.isCurrent)).toHaveLength(1);
});

test.each([['昨天午餐','虚构昨天午餐','2026-10-26'],['午餐','午餐吃了虚构米饭一碗','2026-10-27']] as const)('%s uses the persisted local source-message date without rewriting the event', async (expression,sourceText,expectedDate) => {
  const read = await reader(), family = await createFictionalHousehold(database);
  const current = await meal(family, family.subject.id, { at: null, expression });
  const conversationId = fixtureId(), messageId = fixtureId(), sourceId = fixtureId();
  await context.query('INSERT INTO conversations(id,household_id,owner_member_id) VALUES ($1,$2,$3)', [conversationId, family.household.id, family.operator.id]);
  await context.query(`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text,created_at) VALUES ($1,$2,$3,1,'user',$4,'text',$5,'2026-10-26T16:05:00Z')`, [messageId, family.household.id, conversationId, family.operator.id,sourceText]);
  await context.query(`INSERT INTO source_items(id,household_id,source_kind,message_id) VALUES ($1,$2,'message',$3)`, [sourceId, family.household.id, messageId]);
  await context.query(`INSERT INTO health_event_sources(id,household_id,health_event_id,source_item_id,usage_role) VALUES ($1,$2,$3,$4,'original_statement')`, [fixtureId(), family.household.id, current, sourceId]);
  await meal(family, family.subject.id, { at: `${expectedDate}T05:00:00Z` });
  const value = await read(sqlDatabase, { householdId: family.household.id, currentEventIds: [current], memberRefs: { child: family.subject.id } });
  expect(value.groups[0]).toMatchObject({ date: expectedDate, complete: true });
  expect(value.groups[0]!.items).toHaveLength(2);
  expect((await context.query('SELECT occurred_start_at FROM health_events WHERE id=$1', [current])).rows[0]!.occurred_start_at).toBeNull();
});

test('shared meals keep separate personal amounts and mark absent individual intake unknown', async () => {
  const read = await reader(), family = await createFictionalHousehold(database), current = await meal(family, family.subject.id, { data: { food: '虚构整锅', amount: '十碗' } });
  await context.query(`INSERT INTO health_event_members(id,household_id,health_event_id,member_id,relation_kind) VALUES ($1,$2,$3,$4,'participant')`, [fixtureId(), family.household.id, current, family.operator.id]);
  await context.query(`INSERT INTO health_event_member_details(id,household_id,health_event_id,member_id,detail_schema_version,detail_json,time_precision,confirmation_status,current_revision_no) VALUES ($1,$2,$3,$4,1,'{"food":"虚构米饭","amount":"半碗"}','day','effective',1)`, [fixtureId(), family.household.id, current, family.subject.id]);
  const value = await read(sqlDatabase, { householdId: family.household.id, currentEventIds: [current], memberRefs: { child: family.subject.id, parent: family.operator.id } });
  expect(value.groups.find(group => group.memberRef === 'child')!.items[0]).toMatchObject({ details: { food: '虚构米饭', amount: '半碗' }, intakeStatus: 'reported' });
  expect(value.groups.find(group => group.memberRef === 'parent')).toMatchObject({ complete: false, items: [{ details: null, intakeStatus: 'unknown' }] });
  expect(JSON.stringify(value)).not.toContain('十碗');
});

test('history read bounds retain the current meal and report incomplete coverage', async () => {
  const read = await reader(), family = await createFictionalHousehold(database), current = await meal(family, family.subject.id);
  await meal(family, family.subject.id); await meal(family, family.subject.id);
  const value = await read(sqlDatabase, { householdId: family.household.id, currentEventIds: [current], memberRefs: { child: family.subject.id } }, { maxReadRows: 1 });
  expect(value.groups[0]).toMatchObject({ complete: false });
  expect(value.groups[0]!.items.some(item => item.isCurrent)).toBe(true);
  expect(value.groups[0]!.coverageNotes.join('')).toContain('上限');
});

test('non-diet receipt targets do not create misleading diet omissions and unknown dates stay undated', async () => {
  const read = await reader(), family = await createFictionalHousehold(database), current = await meal(family, family.subject.id, { at: null, expression: '某天午餐' }), measurement = await meal(family, family.subject.id, { kind: 'measurement' });
  const conversationId=fixtureId(),messageId=fixtureId(),sourceId=fixtureId();
  await context.query('INSERT INTO conversations(id,household_id,owner_member_id) VALUES ($1,$2,$3)',[conversationId,family.household.id,family.operator.id]);
  await context.query(`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text,created_at) VALUES ($1,$2,$3,1,'user',$4,'text','某天午餐，日期记不清了','2026-10-26T16:05:00Z')`,[messageId,family.household.id,conversationId,family.operator.id]);
  await context.query(`INSERT INTO source_items(id,household_id,source_kind,message_id) VALUES ($1,$2,'message',$3)`,[sourceId,family.household.id,messageId]);
  await context.query(`INSERT INTO health_event_sources(id,household_id,health_event_id,source_item_id,usage_role) VALUES ($1,$2,$3,$4,'original_statement')`,[fixtureId(),family.household.id,current,sourceId]);
  const value = await read(sqlDatabase, { householdId: family.household.id, currentEventIds: [current, measurement], memberRefs: { child: family.subject.id } });
  expect(value.coverageNotes).toEqual([]);
  expect(value.groups[0]).toMatchObject({ date: null, complete: false, items: [{ isCurrent: true }] });
});

test('two relative dates from one source message stay in separate persisted daily scopes',async()=>{
 const read=await reader(),family=await createFictionalHousehold(database);
 const evening=await meal(family,family.subject.id,{at:null,expression:'昨晚'}),morning=await meal(family,family.subject.id,{at:null,expression:'今早'});
 const conversationId=fixtureId(),messageId=fixtureId(),sourceId=fixtureId();
 await context.query('INSERT INTO conversations(id,household_id,owner_member_id) VALUES ($1,$2,$3)',[conversationId,family.household.id,family.operator.id]);
 await context.query(`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text,created_at) VALUES ($1,$2,$3,1,'user',$4,'text','昨晚和今早分别吃了虚构食品','2026-10-27T16:05:00Z')`,[messageId,family.household.id,conversationId,family.operator.id]);
 await context.query(`INSERT INTO source_items(id,household_id,source_kind,message_id) VALUES ($1,$2,'message',$3)`,[sourceId,family.household.id,messageId]);
 for(const id of [evening,morning])await context.query(`INSERT INTO health_event_sources(id,household_id,health_event_id,source_item_id,usage_role) VALUES ($1,$2,$3,$4,'original_statement')`,[fixtureId(),family.household.id,id,sourceId]);
 const value=await read(sqlDatabase,{householdId:family.household.id,currentEventIds:[evening,morning],memberRefs:{child:family.subject.id}});
 expect(value.groups.map(group=>group.date).sort()).toEqual(['2026-10-27','2026-10-28']);
 expect(value.groups.every(group=>group.items.length===1)).toBe(true);
 expect(value.currentEntriesComplete).toBe(true);
 // A model timestamp on the wrong day must not hide this history from the correct day.
 await context.query('UPDATE health_events SET occurred_start_at=$1,time_precision=$2 WHERE id=$3',['2026-10-28T01:00:00Z','day',evening]);
 const followup=await meal(family,family.subject.id,{at:'2026-10-27T04:00:00Z',expression:'午餐'});
 const reread=await read(sqlDatabase,{householdId:family.household.id,currentEventIds:[followup],memberRefs:{child:family.subject.id}});
 expect(reread.groups[0]!.date).toBe('2026-10-27');expect(reread.groups[0]!.items).toHaveLength(2);
});
