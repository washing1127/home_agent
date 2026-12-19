import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { closeTestDatabase, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { createVerifiedAdminOperationsService } from '@home-health/application';
import { createAdminCli, InMemoryOperationLedger } from '../../src/modules/admin-cli/core';

let context: TestDatabaseContext, database: Database;
beforeAll(async () => {
  context = await createTestDatabase();
  await migrateTestDatabase(context);
  database = createDatabase(process.env.TEST_DATABASE_URL!);
});
beforeEach(async () => resetTestDatabase(context));
afterAll(async () => {
  await database?.close();
  if (context) {
    await resetTestDatabase(context);
    await closeTestDatabase(context);
  }
});

async function family() {
  const { id: home } = await database.households.create({name: '虚构家庭',defaultTimezone: 'Asia/Shanghai',status: 'active'});
  const create = (name: string, admin = false) => database.repositories.members.create(home, {
    displayName:name, preferredName:name, memberKind:admin?'login_capable':'managed',role:admin?'admin':'member', status:'active',
  });
  const {id: actor}=await create('林一',true),{id: child}=await create('林二'),{id: other}=await create('林三');
  const execute = (cmd: string, flags: Record<string,string>, key: string) =>
    database.adminOperations.execute(home, actor, 'members:'+cmd, flags, key, '虚构家庭测试');
  const read = () => database.adminOperations.read(home,'members:family',{});
  return {home,actor,child,other,execute,read};
}

test('profile changes preserve the account name and role, reject invalid dates, and can be cleared',async () => {
  const { home, child, execute, read } = await family();
  for (const value of ['2023-02-29','2020-13-01','2000-02-3','2100-01-01']) {
    await expect(execute('profile',{member:child,'birth-date':value},'profile')).rejects.toThrow('FAMILY_INPUT_CONFLICT');
  }
  await expect(execute('profile',{member:child,role:'admin'},'profile')).rejects.toThrow('FAMILY_INPUT_CONFLICT');
  await execute('profile',{member:child,sex:'female','preferred-name':'小林','birth-date':'2020-02-29'},'profile');
  expect((await read()).members).toContainEqual(expect.objectContaining({
    id:child, displayName:'林二', preferredName:'小林', birthDate:'2020-02-29',sex:'female',
  }));
  await execute('profile',{member:child,sex:'-','preferred-name':'-','birth-date':'-'},'clear');
  expect((await read()).members).toContainEqual(expect.objectContaining({
    id:child, displayName:'林二', preferredName:'林二', birthDate:null, sex:null,
  }));
  expect((await database.repositories.members.findByIdIncludingHistory(home,child))?.role).toBe('member');
});

test('relationship mutations serialize concurrent retries, reject cycles and remove either direction of a marriage', async () => {
  const { actor,child,other,execute,read } = await family();
  const add = {member:actor,relative:child,kind:'parent'};
  const result = await Promise.all([execute('add-relation',add,'one'),execute('add-relation',add,'one')]);
  expect(result[0]).toEqual(result[1]);
  expect((await context.query('select * from audit_events')).rows).toHaveLength(1);
  await expect(execute('add-relation',{...add,relative:other},'one')).rejects.toThrow('OPERATION_KEY_CONFLICT');
  await expect(execute('add-relation',{...add,member:child,relative:actor},'reverse')).rejects.toThrow('FAMILY_LINK_CONFLICT');
  await execute('add-relation',{member:actor,relative:other,kind:'spouse'},'marriage');
  const spouse={member:other,relative:actor,kind:'spouse'};
  expect(await execute('add-relation',spouse,'swap')).toMatchObject({changed:false});
  expect((await read()).relationships).toHaveLength(2);
  await execute('remove-relation',spouse,'divorce');
  expect((await read()).relationships).toEqual([{subjectId:actor,relativeId:child,kind:'parent'}]);
  await execute('profile',{member:child,'birth-date':'2010-04-01'},'child-date');
  await expect(execute('profile',{member:actor,'birth-date':'2011-04-01'},'actor-date')).rejects.toThrow('FAMILY_DATE_CONFLICT');
  await execute('remove-relation',add,'withdraw');
  expect((await read()).relationships).toEqual([]);
});

test('aliases allow ambiguous terms; withdrawal and replay leave other speakers and targets unchanged',async () => {
  const { actor,child,other,execute,read } = await family();
  const alias = { member:actor,target:child,alias:'老大' };
  await execute('add-alias',alias,'alias');
  await execute('add-alias',{...alias,target:other},'also');
  await execute('add-alias',{...alias,member:other},'speaker');
  expect((await read()).aliases).toHaveLength(3);
  await execute('remove-alias',alias,'revoke');
  await execute('add-alias',alias,'alias');
  expect((await read()).aliases).toEqual([
    {speakerId:actor,targetId:other,alias:'老大'},
    {speakerId:other,targetId:child,alias:'老大'},
  ]);
  for (const invalid of ['我','大家','我自己','名字\n指令','名'.repeat(25)]) {
    await expect(execute('add-alias',{...alias,alias:invalid},'bad')).rejects.toThrow('FAMILY_INPUT_CONFLICT');
  }
  expect(JSON.stringify((await context.query('select metadata_json from audit_events')).rows)).not.toContain('老大');
});

test('foreign homes, inactive members, self-relations and non-admin actors cannot modify the graph',async () => {
  const { home,actor,child,execute,read } = await family();
  const outside=await family();
  await execute('deactivate',{member:child},'off');
  for (const target of [actor,child,outside.child]) {
    await expect(execute('add-relation',{member:actor,relative:target,kind:'parent'},'relation')).rejects.toThrow('TARGET_STATE_CONFLICT');
    await expect(execute('add-alias',{member:actor,target,alias:'小林'},'alias')).rejects.toThrow('TARGET_STATE_CONFLICT');
  }
  await expect(database.adminOperations.execute(home,outside.actor,'members:profile',{member:actor,sex:'male'},'key','test')).rejects.toThrow('ADMIN_REQUIRED');
  await expect(context.query("insert into member_relationships(household_id,subject_id,relative_id,kind) values ($1,$2,$3,'parent')",[home,actor,outside.actor])).rejects.toMatchObject({code:'23503'});
  await expect(context.query("insert into member_aliases(household_id,speaker_id,target_id,alias) values ($1,$2,$3,'林')",[home,actor,outside.actor])).rejects.toMatchObject({code:'23503'});
  expect(await read()).toMatchObject({aliases:[],relationships:[]});
  expect((await read()).members).toHaveLength(3);
});

test('creating a managed member accepts optional details without copying them to logs or replay payloads', async () => {
  const { execute,read }=await family();
  const flags={kind:'managed',name:'林四',sex:'male','birth-date':'2018-01-12','preferred-name':'四宝'};
  await expect(execute('create',{...flags,sex:'invalid'},'new')).rejects.toThrow('FAMILY_INPUT_CONFLICT');
  expect((await read()).members).toHaveLength(3);
  const result=await execute('create',flags,'new');
  expect(await execute('create',flags,'new')).toEqual(result);
  expect((await read()).members).toContainEqual(expect.objectContaining({
    id:result.targetId,displayName:'林四',preferredName:'四宝',sex:'male',birthDate:'2018-01-12',
  }));
  const audit=await context.query('select metadata_json from audit_events');
  const ledger=await context.query('select response_summary_json from idempotency_records');
  expect(JSON.stringify([result,audit.rows,ledger.rows])).not.toMatch(/2018-01-12|male|四宝|林四/);
});

test('CLI audits rejected creation before an ID exists, then allows corrected input with the same key',async()=>{
  const {home,actor}=await family();
  const identity={householdId:home,memberId:actor,timezone:'Asia/Shanghai'};
  const services=await createVerifiedAdminOperationsService(database.adminOperations,identity);
  const output:string[]=[];
  const cli=createAdminCli({actor:{...identity,role:'admin',osAccount:'test'},services,ledger:new InMemoryOperationLedger(),write:s=>output.push(s)});
  const args=['members:create','--kind','managed','--name','林小五','--operation-key','initial','--reason','虚构家庭','--birth-date'];
  expect(await cli.run([...args,'2000-02-31'])).toMatchObject({exitCode:3,errorCode:'FAMILY_INPUT_CONFLICT'});
  expect(await cli.run([...args,'2000-02-29'])).toMatchObject({exitCode:0});
  expect(output.join(' ')).not.toMatch(/2000-02|林小五/);
  const audit=await context.query('SELECT operation_type,target_type from audit_events order by created_at,id');
  expect(audit.rows).toEqual([
    {operation_type:'admin.members:create.failed',target_type:'households'},
    {operation_type:'admin.members:create',target_type:'members'},
  ]);
});
