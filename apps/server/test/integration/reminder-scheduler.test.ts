import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createReminderScheduler, createTaskRegistry } from '@home-health/application';
import { createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { registerReminderTaskHandlers } from '../../src/modules/tasks/reminder-handlers';

let context:TestDatabaseContext;let database:Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(async()=>resetTestDatabase(context));
afterAll(async()=>{await database?.close();if(context){await resetTestDatabase(context);await closeTestDatabase(context);}});

const ids={household:'00000000-0000-7000-8000-000000000101',member:'00000000-0000-7000-8000-000000000102',other:'00000000-0000-7000-8000-000000000103'};
async function identity(){await context.query(`INSERT INTO households(id,name,default_timezone,status) VALUES($1,'虚构提醒家庭','Asia/Shanghai','active')`,[ids.household]);await context.query(`INSERT INTO members(id,household_id,member_kind,role,display_name,preferred_name,status) VALUES($1,$2,'login_capable','member','虚构成员','虚构成员','active'),($3,$2,'login_capable','member','另一成员','另一成员','active')`,[ids.member,ids.household,ids.other]);}
async function reminder(input:{recipient?:string;start?:string;version?:number;status?:string}={}){const id=newDatabaseId(),versionId=newDatabaseId(),version=input.version??1,start=input.start??'2026-09-20T00:00:00.000Z',recipient=input.recipient??ids.member,status=input.status??'active';await context.transaction(async tx=>{await tx.query(`INSERT INTO reminders(id,household_id,created_by_member_id,recipient_member_id,content,timezone,recurrence_schema_version,recurrence_rule_json,status,current_version_id) VALUES($1,$2,$3,$4,'虚构服药提醒','Asia/Shanghai',1,$5,$6,$7)`,[id,ids.household,ids.member,recipient,{kind:'daily',startAt:{start}},status,versionId]);await tx.query(`INSERT INTO reminder_versions(id,household_id,reminder_id,version_no,schema_version,content,timezone,recurrence_rule_json,recorded_by_member_id) VALUES($1,$2,$3,$4,1,'虚构服药提醒','Asia/Shanghai',$5,$6)`,[versionId,ids.household,id,version,{kind:'daily',startAt:{start}},ids.member]);});return{id,versionId,version};}

test('提醒 materialize/fire 处理器按固定名称注册到 reminder 队列',()=>{const registry=createTaskRegistry();registerReminderTaskHandlers(registry,createReminderScheduler(database.reminderScheduling));expect(registry.entries().map(value=>[value.taskName,value.queueName])).toEqual([['reminder.materialize/v1','reminder'],['reminder.fire/v1','reminder']]);});

test('并发滚动生成只触发一次且默认静默进入今日待办而不创建 Push 任务',async()=>{
 await identity();const rule=await reminder();const scheduler=createReminderScheduler(database.reminderScheduling);
 const now=new Date('2026-09-20T00:00:00.000Z');const [a,b]=await Promise.all([scheduler.materialize({householdId:ids.household,now}),scheduler.materialize({householdId:ids.household,now})]);
 expect(a.inserted+b.inserted).toBe(30);
 const rows=await context.query<{id:string;scheduled_at:Date}>(`SELECT id,scheduled_at FROM reminder_instances WHERE reminder_id=$1 ORDER BY scheduled_at`,[rule.id]);expect(rows.rows).toHaveLength(30);
 const first=rows.rows[0]!;const fired=await Promise.all([scheduler.fire(ids.household,first.id,new Date(first.scheduled_at.getTime()+1_000)),scheduler.fire(ids.household,first.id,new Date(first.scheduled_at.getTime()+1_000))]);
 expect(fired.map(value=>value.status).sort()).toEqual(['ignored','triggered']);expect(fired.find(value=>value.status==='triggered')).toMatchObject({delivery:'silent'});
 expect((await context.query<{status:string;delivery_mode:string}>(`SELECT status,delivery_mode FROM reminder_instances WHERE id=$1`,[first.id])).rows[0]).toEqual({status:'triggered',delivery_mode:'silent'});
 expect((await database.reminderScheduling.today({householdId:ids.household,memberId:ids.member},new Date(first.scheduled_at.getTime()+1_000))).map(item=>item.id)).toContain(first.id);
 expect((await context.query<{count:string}>(`SELECT count(*) FROM task_records WHERE task_type IN ('notification.push','notification.reconcile_unknown')`)).rows[0]?.count).toBe('0');
 expect((await context.query<{count:string}>(`SELECT count(*) FROM push_attempts`)).rows[0]?.count).toBe('0');
});

test('今日待办仅返回可信收件人，完成和延后按动作键幂等',async()=>{
 await identity();const own=await reminder(),other=await reminder({recipient:ids.other});const ownInstance=newDatabaseId(),otherInstance=newDatabaseId();
 await context.query(`INSERT INTO reminder_instances(id,household_id,reminder_id,reminder_version,scheduled_at,status,trigger_key) VALUES($1,$2,$3,1,'2026-09-20T01:00:00Z','triggered',$4),($5,$2,$6,1,'2026-09-20T02:00:00Z','pending',$7)`,[ownInstance,ids.household,own.id,`own:${ownInstance}`,otherInstance,other.id,`other:${otherInstance}`]);
 expect((await database.reminderScheduling.today({householdId:ids.household,memberId:ids.member},new Date('2026-09-20T04:00:00Z'))).map(row=>row.id)).toEqual([ownInstance]);
 const completed=await Promise.all([database.reminderScheduling.complete({householdId:ids.household,memberId:ids.member},ownInstance,'complete-key',new Date('2026-09-20T04:00:00Z')),database.reminderScheduling.complete({householdId:ids.household,memberId:ids.member},ownInstance,'complete-key',new Date('2026-09-20T04:00:01Z'))]);expect(completed[1]).toEqual(completed[0]);
 const source=newDatabaseId();await context.query(`INSERT INTO reminder_instances(id,household_id,reminder_id,reminder_version,scheduled_at,status,trigger_key) VALUES($1,$2,$3,1,'2026-09-20T03:00:00Z','triggered',$4)`,[source,ids.household,own.id,`source:${source}`]);
 const snoozed=await Promise.all([database.reminderScheduling.snooze({householdId:ids.household,memberId:ids.member},source,'snooze-key',new Date('2026-09-20T05:00:00Z'),new Date('2026-09-20T04:00:00Z')),database.reminderScheduling.snooze({householdId:ids.household,memberId:ids.member},source,'snooze-key',new Date('2026-09-20T05:00:00Z'),new Date('2026-09-20T04:00:00Z'))]);expect(snoozed[1]).toEqual(snoozed[0]);
 await expect(database.reminderScheduling.snooze({householdId:ids.household,memberId:ids.member},source,'snooze-key',new Date('2026-09-20T05:30:00Z'),new Date('2026-09-20T04:00:00Z'))).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
 expect((await context.query<{count:string}>(`SELECT count(*) FROM reminder_instances WHERE snoozed_from_instance_id=$1`,[source])).rows[0]?.count).toBe('1');
 await expect(database.reminderScheduling.complete({householdId:ids.household,memberId:ids.member},source,'complete-key',new Date())).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
 await expect(database.reminderScheduling.snooze({householdId:ids.household,memberId:ids.member},ownInstance,'new-snooze-key',new Date('2026-09-20T06:00:00Z'),new Date('2026-09-20T04:00:00Z'))).rejects.toMatchObject({code:'REMINDER_STATE_CONFLICT'});
 await expect(database.reminderScheduling.complete({householdId:ids.household,memberId:ids.member},otherInstance,'pending-complete',new Date())).rejects.toThrow();
 await expect(database.reminderScheduling.complete({householdId:ids.household,memberId:ids.other},ownInstance,'forged',new Date())).rejects.toThrow();
});

test('暂停取消未来实例，修改到新版本只重建当前版本窗口',async()=>{
 await identity();const old=await reminder();const scheduler=createReminderScheduler(database.reminderScheduling);const now=new Date('2026-09-20T00:00:00Z');await scheduler.materialize({householdId:ids.household,now});
 await context.query(`UPDATE reminders SET status='paused' WHERE id=$1`,[old.id]);expect((await scheduler.replaceFuture(ids.household,old.id,old.version,now)).inserted).toBe(0);expect((await context.query<{count:string}>(`SELECT count(*) FROM reminder_instances WHERE reminder_id=$1 AND status='pending'`,[old.id])).rows[0]?.count).toBe('0');
 const newVersionId=newDatabaseId();await context.transaction(async tx=>{await tx.query(`INSERT INTO reminder_versions(id,household_id,reminder_id,version_no,schema_version,content,timezone,recurrence_rule_json,recorded_by_member_id) VALUES($1,$2,$3,2,1,'虚构修改提醒','Asia/Shanghai',$4,$5)`,[newVersionId,ids.household,old.id,{kind:'daily',startAt:{start:'2026-09-21T01:00:00Z'}},ids.member]);await tx.query(`UPDATE reminders SET status='active',current_version_id=$1,content='虚构修改提醒',recurrence_rule_json=$2 WHERE id=$3`,[newVersionId,{kind:'daily',startAt:{start:'2026-09-21T01:00:00Z'}},old.id]);});
 const result=await scheduler.replaceFuture(ids.household,old.id,2,now);expect(result.inserted).toBeGreaterThan(0);expect((await context.query<{reminder_version:number;status:string}>(`SELECT reminder_version,status FROM reminder_instances WHERE reminder_id=$1 AND status='pending'`,[old.id])).rows.every(row=>row.reminder_version===2)).toBe(true);
});
