import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { createKysely } from '../../../../packages/infrastructure/src/database/client';
import { readFamilyActivity } from '../../../../packages/infrastructure/src/database/family-activity-reader';

let raw: TestDatabaseContext;
let db: ReturnType<typeof createKysely>;
const asOf='2026-09-20T04:00:00.000Z';
beforeAll(async()=>{raw=await createTestDatabase();await migrateTestDatabase(raw);db=createKysely(process.env.TEST_DATABASE_URL!);});
beforeEach(async()=>resetTestDatabase(raw));
afterAll(async()=>{await db?.destroy();if(raw){await resetTestDatabase(raw);await closeTestDatabase(raw);}});
async function family(){
 const home=randomUUID(),actor=randomUUID(),child=randomUUID(),quiet=randomUUID(),inactive=randomUUID(),conversation=randomUUID();
 await raw.query(`INSERT INTO households(id,name,default_timezone,status) VALUES ($1,'虚构家庭','Asia/Shanghai','active')`,[home]);
 for(const [id,kind,status] of [[actor,'login_capable','active'],[child,'managed','active'],[quiet,'login_capable','active'],[inactive,'login_capable','inactive']])await raw.query(`INSERT INTO members(id,household_id,member_kind,role,display_name,preferred_name,status) VALUES ($1,$2,$3,'member','虚构成员','虚构成员',$4)`,[id,home,kind,status]);
 await raw.query(`INSERT INTO conversations(id,household_id,owner_member_id) VALUES ($1,$2,$3)`,[conversation,home,actor]);
 return {home,actor,child,quiet,inactive,conversation,sequence:0};
}
type Family=Awaited<ReturnType<typeof family>>;
async function message(f:Family,at:string,role='user'){
 const id=randomUUID();await raw.query(`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text,created_at) VALUES ($1,$2,$3,$4,$5,$6,'text','虚构正文不应读取',$7)`,[id,f.home,f.conversation,++f.sequence,role,role==='user'?f.actor:null,at]);return id;
}
async function event(f:Family,messageId:string,options:{status?:string;usage?:string;state?:string}={}){
 const id=randomUUID(),source=randomUUID();await raw.query(`INSERT INTO source_items(id,household_id,source_kind,message_id) VALUES ($1,$2,'message',$3)`,[source,f.home,messageId]);
 await raw.query(`INSERT INTO health_events(id,household_id,event_kind,event_schema_version,event_data_json,recorded_by_member_id,time_precision,event_state,confirmation_status,statement_kind,current_revision_no,created_at) VALUES ($1,$2,'daily_health',1,'{}',$3,'unknown',$4,$5,'family_report',1,'2026-09-30T00:00:00Z')`,[id,f.home,f.actor,options.state??'occurred',options.status??'effective']);
 await raw.query(`INSERT INTO health_event_members(id,household_id,health_event_id,member_id,relation_kind) VALUES ($1,$2,$3,$4,'subject')`,[randomUUID(),f.home,id,f.child]);
 await raw.query(`INSERT INTO health_event_sources(id,household_id,health_event_id,source_item_id,usage_role) VALUES ($1,$2,$3,$4,$5)`,[randomUUID(),f.home,id,source,options.usage??'original_statement']);return id;
}
test('只取同家庭活跃成员；代记时间与本人聊天分开，未来消息和助手回复不算活动',async()=>{
 const f=await family(),foreign=await family();
 await message(f,'2026-09-01T16:30:00Z');await message(f,'2026-09-01T23:30:00Z');
 await event(f,await message(f,'2026-09-18T02:00:00Z'));
 await event(f,await message(f,'2026-09-19T02:00:00Z'),{status:'withdrawn'});
 await event(f,await message(f,'2026-09-19T03:00:00Z'),{state:'cancelled'});
 await event(f,await message(f,'2026-09-19T04:00:00Z'),{usage:'correction_basis'});
 await message(f,'2026-09-20T03:00:00Z','assistant');await event(f,await message(f,'2026-09-21T02:00:00Z'));
 await message(foreign,'2026-09-20T03:30:00Z');
 const result=await readFamilyActivity(db,f.home,[f.actor,f.child,f.quiet,f.inactive,foreign.actor],asOf,'Asia/Shanghai');
 expect(result).toHaveLength(3);
 expect(result.find(x=>x.memberId===f.actor)).toEqual({memberId:f.actor,canChat:true,lastChatAt:'2026-09-19T04:00:00.000Z',recentChatDates:['2026-09-19','2026-09-18','2026-09-02'],lastHealthReportAt:null});
 expect(result.find(x=>x.memberId===f.child)).toEqual({memberId:f.child,canChat:false,lastChatAt:null,recentChatDates:[],lastHealthReportAt:'2026-09-18T02:00:00.000Z'});
 expect(result.find(x=>x.memberId===f.quiet)).toEqual({memberId:f.quiet,canChat:true,lastChatAt:null,recentChatDates:[],lastHealthReportAt:null});
 expect(await readFamilyActivity(db,f.home,[f.actor,f.child,f.quiet,f.inactive,foreign.actor],asOf,'Asia/Shanghai')).toEqual(result);
});
test('活动日期按家庭时区去重且最多12日，空范围与非法时间输入受控',async()=>{
 const f=await family();for(let i=1;i<=16;i++)await message(f,`2026-09-${String(i).padStart(2,'0')}T18:00:00Z`);
 const [row]=await readFamilyActivity(db,f.home,[f.actor],asOf,'Asia/Shanghai');
 expect(row?.recentChatDates).toHaveLength(12);expect(row?.recentChatDates[0]).toBe('2026-09-17');expect(row?.recentChatDates.at(-1)).toBe('2026-09-06');
 expect(await readFamilyActivity(db,f.home,[],asOf)).toEqual([]);
 await expect(readFamilyActivity(db,f.home,[f.actor],'not-a-date')).rejects.toThrow();
 await expect(readFamilyActivity(db,f.home,[f.actor],asOf,'Invalid/Zone')).rejects.toThrow();
});

test('有效记忆也能提供代记近况，版本更新时间不代替原始消息时间',async()=>{
 const f=await family(),msg=await message(f,'2026-09-17T02:00:00Z'),source=randomUUID(),memory=randomUUID(),version=randomUUID();
 await raw.transaction(async c=>{
  await c.query('SET CONSTRAINTS ALL DEFERRED');
  await c.query(`INSERT INTO source_items(id,household_id,source_kind,message_id) VALUES ($1,$2,'message',$3)`,[source,f.home,msg]);
  await c.query(`INSERT INTO memories(id,household_id,primary_member_id,memory_type,current_version_id,status) VALUES ($1,$2,$3,'health_fact',$4,'active')`,[memory,f.home,f.child,version]);
  await c.query(`INSERT INTO memory_versions(id,household_id,memory_id,version_no,schema_version,content_json,normalized_text,recorded_by_member_id,statement_kind,confirmation_status,created_at) VALUES ($1,$2,$3,1,1,'{}','虚构内容',$4,'family_report','effective','2026-09-30T00:00:00Z')`,[version,f.home,memory,f.actor]);
  await c.query(`INSERT INTO memory_version_sources(id,household_id,memory_version_id,source_item_id,usage_role) VALUES ($1,$2,$3,$4,'original_statement')`,[randomUUID(),f.home,version,source]);
 });
 expect((await readFamilyActivity(db,f.home,[f.child],asOf))[0]?.lastHealthReportAt).toBe('2026-09-17T02:00:00.000Z');
 await raw.query(`UPDATE memories SET status='withdrawn' WHERE id=$1`,[memory]);
 expect((await readFamilyActivity(db,f.home,[f.child],asOf))[0]?.lastHealthReportAt).toBeNull();
});
