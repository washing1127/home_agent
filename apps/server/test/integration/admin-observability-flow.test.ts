import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createVerifiedAdminOperationsService } from '@home-health/application';
import { createDatabase, newDatabaseId, type Database } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { createAdminCli, InMemoryOperationLedger } from '../../src/modules/admin-cli/core';

let context:TestDatabaseContext,database:Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(()=>resetTestDatabase(context));
afterAll(async()=>{if(database)await database.close();if(context){await resetTestDatabase(context);await closeTestDatabase(context);}});

test('场景13：真实CLI可追溯来源、审计事件和模型用量',async()=>{
  const {household,operator}=await createFictionalHousehold(database);
  await context.query(`UPDATE members SET role='admin' WHERE id=$1`,[operator.id]);
  const conversation=await database.repositories.conversations.create(household.id,{ownerMemberId:operator.id});
  const message=await database.repositories.messages.create(household.id,{conversationId:conversation.id,sequenceNo:'1',role:'user',operatorMemberId:operator.id,contentType:'text',originalText:'虚构来源正文'});
  const source=await database.repositories.sourceItems.create(household.id,{sourceKind:'message',messageId:message.id});
  const memoryId=newDatabaseId(),versionId=newDatabaseId();
  await context.transaction(async tx=>{
    await tx.query(`SET CONSTRAINTS ALL DEFERRED`);
    await tx.query(`INSERT INTO memories(id,household_id,primary_member_id,memory_type,current_version_id,status) VALUES($1,$2,$3,'preference',$4,'active')`,[memoryId,household.id,operator.id,versionId]);
    await tx.query(`INSERT INTO memory_versions(id,household_id,memory_id,version_no,schema_version,content_json,normalized_text,recorded_by_member_id,statement_kind,confirmation_status) VALUES($1,$2,$3,1,1,'{"kind":"fictional"}','虚构记忆',$4,'self_report','effective')`,[versionId,household.id,memoryId,operator.id]);
    await tx.query(`INSERT INTO memory_version_sources(id,household_id,memory_version_id,source_item_id,usage_role) VALUES($1,$2,$3,$4,'original_statement')`,[newDatabaseId(),household.id,versionId,source.id]);
  });
  const auditId=newDatabaseId();
  await context.query(`INSERT INTO audit_events(id,household_id,operator_member_id,operation_type,target_type,target_id,reason,source_item_id,metadata_json) VALUES($1,$2,$3,'admin.test','memory',$4,'虚构验收',$5,'{}')`,[auditId,household.id,operator.id,memoryId,source.id]);
  await context.query(`INSERT INTO provider_calls(id,household_id,provider_type,provider_config_id,service_name,purpose,attempt_no,finished_at,duration_ms,input_tokens,output_tokens,estimated_cost,currency,status) VALUES($1,$2,'model','fake-model','fake-v1','decide_next_step',1,now(),12,123,45,0.01,'CNY','succeeded')`,[newDatabaseId(),household.id]);
  const service=await createVerifiedAdminOperationsService(database.adminOperations,{householdId:household.id,memberId:operator.id,timezone:'Asia/Shanghai'});
  const cli=createAdminCli({actor:{householdId:household.id,memberId:operator.id,role:'admin',osAccount:'fictional'},services:service,ledger:new InMemoryOperationLedger()});
  const memory=await cli.run(['memories:show','--memory',memoryId,'--with-sources']);
  const audit=await cli.run(['audit:list','--limit','25']);
  const usage=await cli.run(['usage:summary','--from','2020-01-01T00:00:00.000Z','--to','2099-01-01T00:00:00.000Z']);
  expect(memory.value).toMatchObject({sources:[{id:source.id,sourceKind:'message',usageRole:'original_statement'}]});
  expect(audit.value).toMatchObject({items:[expect.objectContaining({id:auditId,operationType:'admin.test',sourceItemId:source.id})]});
  expect(usage.value).toMatchObject({calls:[expect.objectContaining({provider:'fake-model',inputTokens:123,outputTokens:45,estimatedCost:'0.01',currency:'CNY'})]});
});
