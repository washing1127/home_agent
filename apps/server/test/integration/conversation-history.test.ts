import { randomUUID } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { AgentRunCoordinator, AgentToolRegistry, createReliableMessageIngress, defaultHarnessProfile, snapshotHarnessProfile, type ModelEngine, type ModelTurnRequest } from '@home-health/application';
import { SafeError } from '@home-health/contracts';
import { createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, createFictionalHousehold, type TestDatabaseContext } from '@home-health/test-support';
import type { ConversationSummary } from '../../../../packages/application/src/agent/conversation-summary';
import type { InputSnapshot } from '../../../../packages/application/src/agent/types';

let context: TestDatabaseContext, database: Database;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { if (database) await database.close(); if (context) { await resetTestDatabase(context); await closeTestDatabase(context); } });

type HistoryInput = InputSnapshot & { previousConversationSummary?: ConversationSummary; historyIncomplete?: boolean };
async function seed(count: number) {
  const { household, operator, subject } = await createFictionalHousehold(database);
  const conversation = await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const messages = Array.from({ length: count }, () => randomUUID());
  for (const [index, id] of messages.entries()) await context.query(`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text) VALUES($1,$2,$3,$4,'user',$5,'text',$6)`, [id, household.id, conversation.id, index + 1, operator.id, `虚构历史消息 ${index + 1}`]);
  await context.query('UPDATE conversations SET next_sequence=$2 WHERE id=$1', [conversation.id, count + 1]);
  const device = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: '虚构上下文测试设备', status: 'active' });
  const session = await database.repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: operator.id, credentialHash: `fictional-${randomUUID()}`, expiresAt: new Date('2099-01-01') });
  const submitted = await createReliableMessageIngress(database.messageStore).submit({ householdId: household.id, operatorMemberId: operator.id, sessionId: session.id }, { schemaVersion: 1, clientMessageKey: randomUUID(), text: '继续刚才的话题' });
  const run = await database.agentRuns.load(household.id, submitted.run.id);
  const profile = defaultHarnessProfile();
  if (!profile.context.sections.some(section => String(section.name) === 'conversationSummary')) profile.context.sections.push({ name: 'conversationSummary', maxTokens: 4096 } as typeof profile.context.sections[number]);
  run.progress.harness = snapshotHarnessProfile(profile);
  return { household, operator, subject, conversation, messages, run, trigger: submitted.message };
}

function summary(anchor: string): ConversationSummary {
  return { version: 1, fingerprint: 'a'.repeat(64), text: '虚构旧话题摘要', sourceMessageIds: [anchor], coveredThroughMessageId: anchor, incomplete: false };
}
async function prior(value: Awaited<ReturnType<typeof seed>>, saved: ConversationSummary, conversationId = value.conversation.id, triggerId = value.messages.at(-1)!) {
  await context.query(`INSERT INTO agent_runs(id,household_id,conversation_id,trigger_message_id,processing_version,status,progress_summary_json,created_at) VALUES($1,$2,$3,$4,0,'completed',$5::jsonb,now()-interval '1 minute')`, [randomUUID(), value.household.id, conversationId, triggerId, JSON.stringify({ receipts: [], conversationSummary: saved })]);
}

test('启用摘要后加载最多 200 条未覆盖消息，并明确标记更早原话未全部装入', async () => {
  const value = await seed(205);
  const loaded = await database.agentRuns.inputs(value.run) as HistoryInput;
  expect(loaded.messages).toHaveLength(200);
  expect(loaded.messages[0]!.id).toBe(value.messages[6]);
  expect(loaded.messages.at(-1)!.id).toBe(value.trigger.id);
  expect(loaded.historyIncomplete).toBe(true);
});

test('有效同会话摘要只覆盖锚点以前，后续原话全部保留', async () => {
  const value = await seed(8), saved = summary(value.messages[3]!);
  await prior(value, saved);
  const loaded = await database.agentRuns.inputs(value.run) as HistoryInput;
  expect(loaded.previousConversationSummary).toEqual(saved);
  expect(loaded.messages.map(message => message.id)).toEqual([...value.messages.slice(4), value.trigger.id]);
  expect(loaded.historyIncomplete ?? false).toBe(false);
});

test('另一个会话的已完成摘要不能进入当前会话', async () => {
  const value = await seed(8);
  const otherConversation = await database.repositories.conversations.create(value.household.id, { ownerMemberId: value.subject.id });
  const otherMessage = randomUUID();
  await context.query(`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text) VALUES($1,$2,$3,1,'user',$4,'text','虚构另一成员私有对话')`, [otherMessage, value.household.id, otherConversation.id, value.subject.id]);
  await prior(value, summary(otherMessage), otherConversation.id, otherMessage);
  const loaded = await database.agentRuns.inputs(value.run) as HistoryInput;
  expect(loaded.previousConversationSummary).toBeUndefined();
  expect(loaded.messages.map(message => message.id)).toEqual([...value.messages, value.trigger.id]);
  expect(loaded.messages.some(message => message.text.includes('另一成员'))).toBe(false);
});

test('另一个家庭的摘要不会进入当前家庭', async () => {
  const value = await seed(4), other = await seed(4);
  await prior(other, { ...summary(other.messages[2]!), text: '虚构其他家庭摘要' });
  const loaded = await database.agentRuns.inputs(value.run) as HistoryInput;
  expect(loaded.previousConversationSummary).toBeUndefined();
  expect(loaded.messages.map(message => message.id)).toEqual([...value.messages, value.trigger.id]);
});

test('摘要锚点不属于本会话时丢弃摘要，不跳过本会话原话', async () => {
  const value = await seed(8);
  await prior(value, summary(randomUUID()));
  const loaded = await database.agentRuns.inputs(value.run) as HistoryInput;
  expect(loaded.previousConversationSummary).toBeUndefined();
  expect(loaded.messages.map(message => message.id)).toEqual([...value.messages, value.trigger.id]);
  expect(loaded.historyIncomplete).toBe(true);
});

test('摘要锚点指向当前消息时无效，不能把本轮请求提前消掉', async () => {
  const value = await seed(8);
  await prior(value, summary(value.trigger.id));
  const loaded = await database.agentRuns.inputs(value.run) as HistoryInput;
  expect(loaded.previousConversationSummary).toBeUndefined();
  expect(loaded.messages.map(message => message.id)).toEqual([...value.messages, value.trigger.id]);
  expect(loaded.historyIncomplete).toBe(true);
});

test('已保存摘要超出本轮自定义预算时保留旧原话，不跳过摘要覆盖范围', async () => {
  const value = await seed(8);
  const profile = structuredClone(value.run.progress.harness!.profile);
  profile.context.sections.find(section => section.name === 'conversationSummary')!.maxTokens = 128;
  value.run.progress.harness = snapshotHarnessProfile(profile);
  await prior(value, { ...summary(value.messages[3]!), text: '虚构摘要'.repeat(80) });
  const loaded = await database.agentRuns.inputs(value.run) as HistoryInput;
  expect(loaded.previousConversationSummary).toBeUndefined();
  expect(loaded.messages.map(message => message.id)).toEqual([...value.messages, value.trigger.id]);
  expect(loaded.historyIncomplete).toBe(true);
});

test('未启用摘要的旧配置仍使用原来的 50 条窗口', async () => {
  const value = await seed(60);
  delete value.run.progress.harness;
  const loaded = await database.agentRuns.inputs(value.run) as HistoryInput;
  expect(loaded.messages).toHaveLength(50);
  expect(loaded.messages.at(-1)!.id).toBe(value.trigger.id);
  expect(loaded.previousConversationSummary).toBeUndefined();
});

test('同一 Run 重试保持已保存的原话快照，不受后来出现的摘要影响', async () => {
  const value = await seed(8), captured: ModelTurnRequest[] = [];
  const coordinator = new AgentRunCoordinator({ store: database.agentRuns, harnessProfile: value.run.progress.harness!.profile, model: {
    async invoke(_run, request) {
      captured.push(structuredClone(request));
      if (captured.length === 1) throw new SafeError({ code: 'FAKE_NETWORK', category: 'provider', retryable: true, userMessage: '虚构临时故障' });
      return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '继续讨论虚构话题', evidenceRefs: [], receiptRefs: [] } };
    },
  } });
  expect(await coordinator.execute(value.household.id, value.run.runId)).toMatchObject({ status: 'failed_retryable' });
  const frozen = (await database.agentRuns.load(value.household.id, value.run.runId)).progress.inputSnapshot;
  await prior(value, summary(value.messages[3]!));
  expect(await coordinator.execute(value.household.id, value.run.runId)).toMatchObject({ status: 'completed' });
  expect(captured).toHaveLength(2);
  expect(captured[1]!.messages).toEqual(captured[0]!.messages);
  expect((await database.agentRuns.load(value.household.id, value.run.runId)).progress.inputSnapshot).toEqual(frozen);
});

test('工具结果持久化后主模型失败，新 coordinator 重试恢复结果与来源且不重复查询', async () => {
  const value = await seed(2), tools = new AgentToolRegistry();
  let toolCalls = 0, modelCalls = 0;
  tools.register({ name: 'test.lookup', version: 1, sideEffect: 'read_only', inputSchema: Type.Object({}, { additionalProperties: false }), outputSchema: Type.Object({ text: Type.String() }, { additionalProperties: false }), async execute() {
    toolCalls++;
    return { data: { text: '虚构只读查询结果' }, evidenceRefs: [] };
  } });
  const profile = structuredClone(value.run.progress.harness!.profile);
  profile.tools.decision = ['test.lookup'];
  const model: ModelEngine = { async invoke(_run, request) {
    modelCalls++;
    if (modelCalls === 1) return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'tool_requests', requests: [{ requestKey: 'read-context', tool: 'test.lookup', toolVersion: 1, arguments: {}, reasonCode: 'context_missing' }] };
    if (modelCalls === 2) throw new SafeError({ code: 'FAKE_NETWORK', category: 'provider', retryable: true, userMessage: '虚构模型临时失败' });
    expect(request.toolResults).toEqual([expect.objectContaining({ status: 'succeeded', data: { text: '虚构只读查询结果' }, evidenceRefs: [expect.any(String)] })]);
    return { protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '根据已查询到的虚构资料继续回答', evidenceRefs: request.toolResults.flatMap(result => result.evidenceRefs), receiptRefs: [] } };
  } };
  const dependencies = { store: database.agentRuns, harnessProfile: profile, tools, model, preserveModelReply: true };
  expect(await new AgentRunCoordinator(dependencies).execute(value.household.id, value.run.runId)).toMatchObject({ status: 'failed_retryable' });
  const saved = await database.agentRuns.load(value.household.id, value.run.runId);
  expect(saved.progress.toolResults).toHaveLength(1);
  expect(saved.progress.toolEvidenceBindings).toEqual(expect.objectContaining(Object.fromEntries(saved.progress.toolResults![0]!.evidenceRefs.map(ref => [ref, expect.any(String)]))));
  expect(await new AgentRunCoordinator(dependencies).execute(value.household.id, value.run.runId)).toMatchObject({ status: 'completed' });
  expect(toolCalls).toBe(1);
  expect(modelCalls).toBe(3);
  expect((await database.repositories.toolCalls.listIncludingHistory(value.household.id)).items).toHaveLength(1);
  const after = await database.agentRuns.load(value.household.id, value.run.runId);
  expect(after.progress.toolResults).toEqual(saved.progress.toolResults);
  expect(after.progress.toolEvidenceBindings).toEqual(saved.progress.toolEvidenceBindings);
});

test('健康补查使用真实数据库的成员与当地日期筛选，不返回原始聊天',async()=>{
  const {RetrievalService,DefaultRetrievalStrategy,ContextBudgetStrategy}=await import('@home-health/application');
  const {createHealthContextTool}=await import('../../../../packages/application/src/tools/health-context');
  const value=await seed(1),event=randomUUID(),source=randomUUID();
  await context.query(`INSERT INTO health_events(id,household_id,event_kind,event_schema_version,event_data_json,recorded_by_member_id,occurred_start_at,time_precision,timezone,event_state,confirmation_status,statement_kind,current_revision_no,normalized_text) VALUES($1,$2,'measurement',1,'{"value":17,"unit":"kg"}',$3,'2026-12-01T16:00:00Z','day','Asia/Shanghai','occurred','effective','family_report',1,'虚构体重记录')`,[event,value.household.id,value.operator.id]);
  await context.query(`INSERT INTO health_event_members(id,household_id,health_event_id,member_id,relation_kind) VALUES($1,$2,$3,$4,'subject')`,[randomUUID(),value.household.id,event,value.subject.id]);
  await context.query(`INSERT INTO source_items(id,household_id,source_kind,message_id,location_json) VALUES($1,$2,'message',$3,'{}')`,[source,value.household.id,value.trigger.id]);
  await context.query(`INSERT INTO health_event_sources(id,household_id,health_event_id,source_item_id,usage_role) VALUES($1,$2,$3,$4,'original_statement')`,[randomUUID(),value.household.id,event,source]);
  const tool=createHealthContextTool({retrieval:new RetrievalService(database.retrieval,new DefaultRetrievalStrategy(),new ContextBudgetStrategy({maxCandidates:50,maxDetails:20,maxBytes:64000,maxTokens:64000})),async listMembers(){return[{id:value.operator.id,label:'虚构记录者'},{id:value.subject.id,label:'虚构主体'}];}});
  const result=await tool.execute({relatedMemberRefs:[value.subject.id],query:'',categories:['measurement'],from:'2026-12-02T00:00:00+08:00',to:'2026-12-03T00:00:00+08:00'},{householdId:value.household.id,operatorMemberId:value.operator.id,signal:new AbortController().signal,deadlineAt:new Date(Date.now()+10000),resolveUrlRef(){throw new Error('unused');}});
  expect(result.data).toMatchObject({records:[{members:['虚构主体'],localDate:'2026-12-02',details:{value:17,unit:'kg'}}],coverage:{includedCount:1}});
  expect(JSON.stringify(result.data)).not.toContain('继续刚才的话题');
});
