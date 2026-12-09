import {afterAll,beforeAll,beforeEach,expect,test} from 'vitest';
import {createDatabase,type Database} from '@home-health/infrastructure';
import {createReliableMessageIngress} from '@home-health/application';
import {createTestDatabase,migrateTestDatabase,resetTestDatabase,closeTestDatabase,createFictionalHousehold,createTestSession,fixtureId,type TestDatabaseContext} from '@home-health/test-support';
import type {TrustedRunContext,DietNutritionArchive} from '../../../../packages/application/src/agent/types';
import type {DailyDietContext} from '../../../../packages/application/src/health-insights/daily-diet-context';
let context:TestDatabaseContext,database:Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(()=>resetTestDatabase(context));
afterAll(async()=>{await database.close();await resetTestDatabase(context);await closeTestDatabase(context);});
type Family=Awaited<ReturnType<typeof createFictionalHousehold>>;
async function makeFamily(){const family=await createFictionalHousehold(database),session=await createTestSession(database,family.household.id,family.operator.id);await database.repositories.conversations.create(family.household.id,{ownerMemberId:family.operator.id});return{family,identity:{householdId:family.household.id,operatorMemberId:family.operator.id,sessionId:session.sessionId}};}
async function meal(family:Family,memberId=family.operator.id){
 const id=fixtureId();
 await context.query(`INSERT INTO health_events(id,household_id,event_kind,event_schema_version,event_data_json,recorded_by_member_id,occurred_start_at,time_precision,original_time_expression,timezone,event_state,confirmation_status,statement_kind,current_revision_no,normalized_text) VALUES($1,$2,'diet',1,$3,$4,'2026-12-09T04:00:00Z','day','午餐','Asia/Shanghai','occurred','effective','family_report',1,'虚构午餐')`,[id,family.household.id,JSON.stringify({items:[{name:'虚构米饭',amount:150,unit:'克'}]}),family.operator.id]);
 await context.query(`INSERT INTO health_event_members(id,household_id,health_event_id,member_id,relation_kind) VALUES($1,$2,$3,$4,'subject')`,[fixtureId(),family.household.id,id,memberId]);return id;
}
async function openRun(fixture:Awaited<ReturnType<typeof makeFamily>>,eventIds:string[],db=database){
 const sent=await createReliableMessageIngress(db.messageStore).submit(fixture.identity,{schemaVersion:1,clientMessageKey:fixtureId(),text:'汇总今天已记录的虚构饮食'});
 const snapshot=await db.agentRuns.load(fixture.family.household.id,sent.run.id);
 const run:TrustedRunContext={...snapshot,signal:new AbortController().signal,deadlineAt:new Date('2099-01-01'),memberRefs:new Map([['self',fixture.family.operator.id],['child',fixture.family.subject.id]]),evidenceRefs:new Map(),targetRefs:new Map(),confirmationRefs:new Map(),confirmationActionTypes:new Map(),receipts:[],allowedActions:new Set(),allowedTools:new Set(),assertCurrent:async()=>db.agentRuns.assertCurrent(run)};
 const scope=await db.agentRuns.dailyDietContext!(run,eventIds);run.progress.nutritionContext=scope;await db.agentRuns.saveProgress(run,run.progress);return{run,scope};
}
const values=(scope:DailyDietContext,kcal=330,source:'provider'|'model'='model'):DietNutritionArchive=>({providerEstimates:[],modelEstimates:[],[source==='provider'?'providerEstimates':'modelEstimates']:scope.groups.flatMap(group=>group.items.map(item=>({eventRef:item.eventRef,energyKcal:kcal,proteinGrams:23,carbohydrateGrams:42,fatGrams:7,assumptions:'虚构照片份量估算，非精确称量'})))});

test('later runs and recreated database clients reuse the original value and provenance',async()=>{
 const fixture=await makeFamily(),eventId=await meal(fixture.family),first=await openRun(fixture,[eventId]);
 expect(await database.agentRuns.saveDietNutrition!(first.run,first.scope,values(first.scope))).toEqual(values(first.scope));
 const fresh=createDatabase(process.env.TEST_DATABASE_URL!);
 try{
  const next=await openRun(fixture,[eventId],fresh);next.scope.groups[0]!.items[0]!.isCurrent=false;
  expect(await fresh.agentRuns.loadDietNutrition!(next.run,next.scope)).toEqual(values(first.scope));
  expect(await fresh.agentRuns.saveDietNutrition!(next.run,next.scope,values(next.scope,415,'provider'))).toEqual(values(first.scope));
  const rows=(await context.query('SELECT source,source_run_id,input_json FROM diet_nutrition_snapshots')).rows;
  expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({source:'model',source_run_id:first.run.runId});expect(rows[0]!.input_json).not.toHaveProperty('isCurrent');
 }finally{await fresh.close();}
});

test('concurrent attempts return one canonical winner and duplicate retries do not add rows',async()=>{
 const fixture=await makeFamily(),eventId=await meal(fixture.family),{run,scope}=await openRun(fixture,[eventId]);
 const member=await database.repositories.members.create(fixture.family.household.id,{displayName:'虚构另一位成员',preferredName:'另一位成员',memberKind:'login_capable',role:'member',status:'active'});
 const session=await createTestSession(database,fixture.family.household.id,member.id);await database.repositories.conversations.create(fixture.family.household.id,{ownerMemberId:member.id});
 const other=await openRun({...fixture,identity:{householdId:fixture.family.household.id,operatorMemberId:member.id,sessionId:session.sessionId}},[eventId]);
 const [one,two]=await Promise.all([database.agentRuns.saveDietNutrition!(run,scope,values(scope,330)),database.agentRuns.saveDietNutrition!(other.run,other.scope,values(other.scope,415))]);
 expect(one).toEqual(two);expect(one.modelEstimates).toHaveLength(1);
 expect(await database.agentRuns.saveDietNutrition!(run,scope,values(scope,500))).toEqual(one);
 expect((await context.query('SELECT count(*)::int AS n FROM diet_nutrition_snapshots')).rows[0]!.n).toBe(1);
});

test('corrected versions receive a new snapshot, withdrawn records disappear from the active scope',async()=>{
 const fixture=await makeFamily(),eventId=await meal(fixture.family),first=await openRun(fixture,[eventId]);
 await database.agentRuns.saveDietNutrition!(first.run,first.scope,values(first.scope));
 // Storage-level fixture models the version/eligibility change made by health_event.correct/retract.
 await context.query(`UPDATE health_events SET current_revision_no=2,event_data_json=$2 WHERE id=$1`,[eventId,JSON.stringify({items:[{name:'虚构米饭',amount:80,unit:'克'}]})]);
 const next=await openRun(fixture,[eventId]);expect(next.scope.groups[0]!.items[0]!.eventRef).not.toBe(first.scope.groups[0]!.items[0]!.eventRef);
 expect(await database.agentRuns.loadDietNutrition!(next.run,next.scope)).toEqual({providerEstimates:[],modelEstimates:[]});
 await database.agentRuns.saveDietNutrition!(next.run,next.scope,values(next.scope,200,'provider'));
 await context.query(`UPDATE health_events SET confirmation_status='withdrawn',current_revision_no=3 WHERE id=$1`,[eventId]);
 const withdrawn=await openRun(fixture,[eventId]);expect(withdrawn.scope.groups).toEqual([]);
 expect(await database.agentRuns.loadDietNutrition!(withdrawn.run,withdrawn.scope)).toEqual({providerEstimates:[],modelEstimates:[]});
 expect((await context.query('SELECT count(*)::int AS n FROM diet_nutrition_snapshots')).rows[0]!.n).toBe(2);
});

test('households and member-specific records never share estimates; tampered scope is rejected',async()=>{
 const fixture=await makeFamily(),other=await makeFamily();
 const own=await meal(fixture.family),child=await meal(fixture.family,fixture.family.subject.id),foreign=await meal(other.family);
 const first=await openRun(fixture,[own]);await database.agentRuns.saveDietNutrition!(first.run,first.scope,values(first.scope));
 const childRun=await openRun(fixture,[child]);expect(await database.agentRuns.loadDietNutrition!(childRun.run,childRun.scope)).toEqual({providerEstimates:[],modelEstimates:[]});
 const foreignRun=await openRun(other,[foreign]);expect(await database.agentRuns.loadDietNutrition!(foreignRun.run,foreignRun.scope)).toEqual({providerEstimates:[],modelEstimates:[]});
 const forged=structuredClone(childRun.scope);forged.groups[0]!.items[0]!.eventRef=first.scope.groups[0]!.items[0]!.eventRef;
 await expect(database.agentRuns.loadDietNutrition!(childRun.run,forged)).rejects.toMatchObject({code:'NUTRITION_ARCHIVE_SCOPE_INVALID'});
});

test('invalid batches roll back completely, unknown nutrients remain eligible for a later result',async()=>{
 const fixture=await makeFamily(),eventId=await meal(fixture.family),{run,scope}=await openRun(fixture,[eventId]);
 const none=values(scope);for(const item of none.modelEstimates){item.energyKcal=null;item.proteinGrams=null;item.fatGrams=null;item.carbohydrateGrams=null;}
 expect(await database.agentRuns.saveDietNutrition!(run,scope,none)).toEqual({providerEstimates:[],modelEstimates:[]});
 const invalid=values(scope);invalid.modelEstimates.push({...invalid.modelEstimates[0]!,eventRef:'diet-'+'f'.repeat(24)});
 await expect(database.agentRuns.saveDietNutrition!(run,scope,invalid)).rejects.toMatchObject({code:'NUTRITION_ARCHIVE_SCOPE_INVALID'});
 expect((await context.query('SELECT count(*)::int AS n FROM diet_nutrition_snapshots')).rows[0]!.n).toBe(0);
 expect(await database.agentRuns.saveDietNutrition!(run,scope,values(scope))).toEqual(values(scope));
});
