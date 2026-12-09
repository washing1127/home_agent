import {afterAll,beforeAll,beforeEach,expect,test} from 'vitest';
import {createDatabase,newDatabaseId,type Database} from '@home-health/infrastructure';
import {createFictionalHousehold,createTestDatabase,migrateTestDatabase,resetTestDatabase,closeTestDatabase,type TestDatabaseContext} from '@home-health/test-support';
import {createReliableMessageIngress} from '@home-health/application';
let context:TestDatabaseContext,database:Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(()=>resetTestDatabase(context));
afterAll(async()=>{if(database)await database.close();if(context){await resetTestDatabase(context);await closeTestDatabase(context);}});
async function setup(){
 const {household,operator}=await createFictionalHousehold(database);
 const device=await database.repositories.devices.create(household.id,{memberId:operator.id,displayName:'虚构附件设备',status:'active'});
 const session=await database.repositories.deviceSessions.create(household.id,{deviceId:device.id,memberId:operator.id,credentialHash:newDatabaseId(),expiresAt:new Date('2099-01-01')});
 await database.repositories.conversations.create(household.id,{ownerMemberId:operator.id});
 return{householdId:household.id,operatorMemberId:operator.id,sessionId:session.id};
}
async function photo(identity:Awaited<ReturnType<typeof setup>>,texts=['图片识别：鸡肉与米饭'],withSources=true){
 const attachment=await database.attachmentStore.create(identity,{clientAttachmentKey:newDatabaseId(),fileName:'synthetic.png',declaredMediaType:'image/png',object:{storageKey:'sha256/bb/'+'b'.repeat(64),sizeBytes:3,sha256:'b'.repeat(64),detectedMediaType:'image/png'}});
 const submitted=await createReliableMessageIngress(database.messageStore).submit(identity,{schemaVersion:1,clientMessageKey:newDatabaseId(),attachmentIds:[attachment.id]});
 const children=[];
 for(const [index,text] of texts.entries()){
  const id=newDatabaseId(),sourceId=newDatabaseId();
  await context.query(`INSERT INTO attachment_derivatives(id,household_id,attachment_id,derivative_type,schema_version,text_content,status,processor_version,processing_version,fingerprint,part_no) VALUES($1,$2,$3,'ocr',1,$4,'completed','test',1,$5,$6)`,[id,identity.householdId,attachment.id,text,'c'.repeat(64),index+1]);
  if(withSources)await context.query(`INSERT INTO source_items(id,household_id,source_kind,attachment_derivative_id) VALUES($1,$2,'attachment_derivative',$3)`,[sourceId,identity.householdId,id]);
  children.push({id,sourceId,text});
 }
 await context.query(`UPDATE task_records SET status='succeeded',finished_at=now() WHERE household_id=$1 AND target_id=$2`,[identity.householdId,attachment.id]);
 return{submitted,children};
}
async function followup(identity:Awaited<ReturnType<typeof setup>>){
 const submitted=await createReliableMessageIngress(database.messageStore).submit(identity,{schemaVersion:1,clientMessageKey:newDatabaseId(),text:'中午发的照片就是今天的午餐'});
 return database.agentRuns.inputs(await database.agentRuns.load(identity.householdId,submitted.run.id));
}
test('photo-only prior message keeps completed derivative source, parent and original timestamp on follow-up',async()=>{
 const identity=await setup(),previous=await photo(identity);
 await context.query(`UPDATE messages SET created_at='2026-12-09T03:43:00Z' WHERE id=$1`,[previous.submitted.message.id]);
 const loaded=await followup(identity),parentIndex=loaded.messages.findIndex(message=>message.id===previous.submitted.message.id);
 expect(loaded.messages[parentIndex+1]).toMatchObject({...previous.children[0],parentMessageId:previous.submitted.message.id,createdAt:'2026-12-09T03:43:00.000Z'});
 expect(loaded.messages.at(-1)!.text).toBe('中午发的照片就是今天的午餐');
});
test('historical derivatives never cross household or conversation boundaries',async()=>{
 const identity=await setup(),other=await setup();
 const foreign=await photo(other,['虚构另一家庭照片']);
 const otherMember=(await database.repositories.members.listIncludingHistory(identity.householdId)).items.find(member=>member.id!==identity.operatorMemberId)!;
 await database.repositories.conversations.create(identity.householdId,{ownerMemberId:otherMember.id});
 const device=await database.repositories.devices.create(identity.householdId,{memberId:otherMember.id,displayName:'虚构其他会话设备',status:'active'});
 const session=await database.repositories.deviceSessions.create(identity.householdId,{deviceId:device.id,memberId:otherMember.id,credentialHash:newDatabaseId(),expiresAt:new Date('2099-01-01')});
 const own=await photo({householdId:identity.householdId,operatorMemberId:otherMember.id,sessionId:session.id});
 const loaded=await followup(identity);
 expect(loaded.messages.some(message=>[foreign.children[0]!.id,own.children[0]!.id].includes(message.id))).toBe(false);
});
test('historical derivative budgets keep whole entries and mark incomplete; newest four photo parents only',async()=>{
 const identity=await setup(),photos:Awaited<ReturnType<typeof photo>>[]=[];
 for(let i=0;i<5;i++)photos.push(await photo(identity,[`虚构照片${i}`]));
 const loaded=await followup(identity);
 expect(loaded.messages.filter(message=>message.parentMessageId)).toHaveLength(4);
 expect(loaded.messages.some(message=>message.id===photos[0]!.children[0]!.id)).toBe(false);
 expect(loaded.historyIncomplete).toBe(true);
});
test('historical texts have per-parent, per-entry and total limits; missing evidence is not fabricated',async()=>{
 const identity=await setup();
 await photo(identity,Array.from({length:10},(_,i)=>`虚构多页${i}`));
 await photo(identity,['大'.repeat(16001),'甲'.repeat(16000),'乙'.repeat(16000),'应超总额']);
 await photo(identity,['无来源虚构附件'],false);
 const loaded=await followup(identity),children=loaded.messages.filter(message=>message.parentMessageId);
 expect(children.map(message=>message.text)).toEqual(['甲'.repeat(16000),'乙'.repeat(16000)]);
 expect(children.every(message=>message.sourceId.length>0)).toBe(true);
 expect(loaded.historyIncomplete).toBe(true);
});

test.each(['pending','failed'])('an earlier %s attachment marks history incomplete but does not block the follow-up',async(status)=>{
 const identity=await setup(),previous=await photo(identity);
 await context.query('UPDATE attachment_derivatives SET status=$2 WHERE id=$1',[previous.children[0]!.id,status]);
 if(status==='pending')await context.query(`UPDATE task_records SET status='waiting_retry',finished_at=null WHERE household_id=$1 AND target_type='attachment'`,[identity.householdId]);
 const loaded=await followup(identity);
 expect(loaded.messages.some(message=>message.id===previous.submitted.message.id)).toBe(true);
 expect(loaded.messages.some(message=>message.id===previous.children[0]!.id)).toBe(false);
 expect(loaded.messages.at(-1)!.text).toBe('中午发的照片就是今天的午餐');
 expect(loaded.historyIncomplete).toBe(true);
});
