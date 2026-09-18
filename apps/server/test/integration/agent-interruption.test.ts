import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { createFictionalHousehold, createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, type TestDatabaseContext } from '@home-health/test-support';
import { ContextBudgetStrategy, createReliableMessageIngress } from '@home-health/application';
import { AgentRunCoordinator } from '../../../../packages/application/src/agent/run-coordinator';
import { ContextAssembler } from '../../../../packages/application/src/agent/context-assembler';
import { AgentToolRegistry } from '../../../../packages/application/src/tools/registry';
import type { ModelEngine, TrustedRunContext } from '../../../../packages/application/src/agent/types';
import { MODEL_TURN_PROTOCOL } from '../../../../packages/contracts/src/model-turn';
let context: TestDatabaseContext, database: Database;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { if (database) await database.close(); if (context) { await resetTestDatabase(context); await closeTestDatabase(context); } });
async function setup() {
  const { household, operator } = await createFictionalHousehold(database);
  const device = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: '虚构设备', status: 'active' });
  const session = await database.repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: operator.id, credentialHash: 'fictional', expiresAt: new Date('2099-01-01') });
  await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  return { householdId: household.id, operatorMemberId: operator.id, sessionId: session.id };
}
const response = { protocol: MODEL_TURN_PROTOCOL, kind: 'final_response' as const, schemaVersion: 1 as const, message: { text: '虚构测试回复', evidenceRefs: [], receiptRefs: [] } };
test('PostgreSQL 首次保存并恢复检索上下文时保持临时引用和覆盖统计稳定', async () => {
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const submitted = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'retrieval-resume', text: '查询虚构健康记录' });
  const first = await database.agentRuns.load(identity.householdId, submitted.run.id);
  const targetId = '20000000-0000-7000-8000-000000000101';
  const sourceId = '20000000-0000-7000-8000-000000000201';
  await database.agentRuns.saveProgress(first, {
    receipts: [],
    retrievalContext: [{ kind: 'health_event', status: 'effective', text: '虚构体温记录', memberRefs: ['member-1'], recordedByMemberRef: 'member-1', occurredAt: '2026-09-18T01:00:00.000Z', category: 'measurement', householdEvent: false, currentVersion: 1, details: { value: 38.5 }, evidenceRefs: ['retrieval-evidence-1'], targetRef: 'retrieval-object-1' }],
    retrievalTargetBindings: { 'retrieval-object-1': targetId },
    retrievalEvidenceBindings: { 'retrieval-evidence-1': sourceId },
    retrievalCoverage: { truncated: true, truncationReasons: ['byte_limit'], candidateCount: 3, expandedCount: 2, includedCount: 1 },
  });

  const restored = await database.agentRuns.load(identity.householdId, submitted.run.id);
  const run: TrustedRunContext = { ...restored, signal: new AbortController().signal, deadlineAt: new Date('2099-01-01'), memberRefs: new Map(), evidenceRefs: new Map(Object.entries(restored.progress.retrievalEvidenceBindings ?? {})), targetRefs: new Map(Object.entries(restored.progress.retrievalTargetBindings ?? {})), confirmationRefs: new Map(), confirmationActionTypes: new Map(), receipts: restored.progress.receipts, allowedTools: new Set(), allowedActions: new Set(), assertCurrent: async () => database.agentRuns.assertCurrent(restored) };
  const request = await new ContextAssembler(database.agentRuns, new AgentToolRegistry()).assemble(run);

  expect(request.retrievedContext).toEqual(restored.progress.retrievalContext);
  expect(request.retrievalCoverage).toEqual(restored.progress.retrievalCoverage);
  expect(run.targetRefs.get('retrieval-object-1')).toBe(targetId);
  expect(run.evidenceRefs.get('retrieval-evidence-1')).toBe(sourceId);
});
test('预算接受的递归有界详情可由真实ProgressSchema保存',async()=>{const identity=await setup(),ingress=createReliableMessageIngress(database.messageStore),submitted=await ingress.submit(identity,{schemaVersion:1,clientMessageKey:'bounded-progress',text:'虚构查询'}),run=await database.agentRuns.load(identity.householdId,submitted.run.id),targetId='20000000-0000-7000-8000-000000000101',sourceId='20000000-0000-7000-8000-000000000201';const budget=new ContextBudgetStrategy({maxCandidates:1,maxDetails:1,maxBytes:1_000_000,maxTokens:1_000_000}).allocate([{candidate:{id:targetId,householdId:identity.householdId,kind:'health_event',memberIds:[identity.operatorMemberId],recordedByMemberId:identity.operatorMemberId,confirmationStatus:'effective',householdEvent:false,normalizedText:'虚构',priority:1,currentVersion:1},text:'虚构',evidenceSourceIds:[sourceId],structuredData:{text:'x'.repeat(4001),values:Array.from({length:65},(_,index)=>index)},memberDetails:[{text:'x'.repeat(4001),values:Array.from({length:65},(_,index)=>index)}],sourceEvidence:[{sourceId,location:{text:'x'.repeat(4001),values:Array.from({length:65},(_,index)=>index)}}]}]);const item=budget.items[0]!;await database.agentRuns.saveProgress(run,{receipts:[],retrievalContext:[{kind:'health_event',status:'effective',text:item.text,memberRefs:['member-1'],recordedByMemberRef:'member-1',householdEvent:false,currentVersion:1,details:item.structuredData!,memberDetails:item.memberDetails!,sourceEvidence:item.sourceEvidence!.map(value=>{const record={...(value as Record<string,unknown>)};delete record.sourceId;return{...record,evidenceRef:'retrieval-evidence-1'};}),evidenceRefs:['retrieval-evidence-1'],targetRef:'retrieval-object-1'}],retrievalTargetBindings:{'retrieval-object-1':targetId},retrievalEvidenceBindings:{'retrieval-evidence-1':sourceId},retrievalCoverage:{truncated:budget.truncated,truncationReasons:[...budget.truncationReasons],...budget.coverage}});expect((await database.agentRuns.load(identity.householdId,submitted.run.id)).progress.retrievalCoverage?.truncationReasons).toContain('content_limit');});
test('PostgreSQL新消息持久推进版本，正在模型调用的旧运行取消且不能保存迟到回复', async () => {
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'first', text: '第一条虚构消息' });
  expect(database.agentRuns, 'Durable Agent Run store must exist').toBeDefined();
  let aborted = false;
  const model: ModelEngine = { async invoke(run) { await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'second', text: '第二条虚构消息' }); await new Promise(resolve => setTimeout(resolve, 30)); aborted = run.signal.aborted; return response; } };
  const coordinator = new AgentRunCoordinator({ store: database.agentRuns, model, pollIntervalMs: 5 });
  expect(await coordinator.execute(identity.householdId, first.run.id)).toEqual({ status: 'superseded' });
  await new Promise(resolve => setTimeout(resolve, 40)); expect(aborted).toBe(true);
  const messages = (await database.repositories.messages.listIncludingHistory(identity.householdId)).items;
  expect(messages).toHaveLength(2); expect(messages.every(message => message.role === 'user')).toBe(true);
  const transitions = (await database.repositories.agentRunTransitions.listIncludingHistory(identity.householdId)).items.filter(row => row.runId === first.run.id && row.toStatus === 'superseded');
  expect(transitions).toHaveLength(1);
});
test('最终回复与处理版本在同一数据库事务校验，过期结果不能生效', async () => {
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'first', text: '虚构消息' });
  expect(database.agentRuns, 'Durable Agent Run store must exist').toBeDefined();
  const run = await database.agentRuns.load(identity.householdId, first.run.id);
  await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'second', text: '打断消息' });
  await expect(database.agentRuns.saveResponse(run, response, { receipts: [] }, 'completed')).rejects.toMatchObject({ code: 'RUN_SUPERSEDED' });
  expect((await database.repositories.messages.listIncludingHistory(identity.householdId)).items).toHaveLength(2);
});

test('业务动作和回执同事务提交，后续新消息保留已提交动作且禁止旧运行再次写入', async () => {
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'record', text: '记录虚构健康事件' });
  let secondId = '';
  const model: ModelEngine = { async invoke(_run, request) {
    if (request.purpose === 'decide_next_step') return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: [{ proposalKey: 'event', action: 'health_event.record', actionVersion: 1, sourceRefs: [request.messages[0]!.evidenceRef], payload: { relatedMemberRefs: [request.members[0]!.memberRef], eventKind: 'daily_health', occurredAt: { originalExpression: '今天', precision: 'day', start: '2026-09-18T00:00:00.000Z' }, eventState: 'occurred', statementKind: 'family_report', detailsSchemaVersion: 1, details: { text: '虚构状态' } } }] };
    secondId = (await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'interrupt', text: '打断旧回复' })).run.id;
    return { ...response, message: { ...response.message, receiptRefs: request.priorReceipts.map(receipt => receipt.receiptRef) } };
  } };
  const coordinator = new AgentRunCoordinator({ store: database.agentRuns, model });
  expect(await coordinator.execute(identity.householdId, first.run.id)).toEqual({ status: 'superseded' });
  expect((await database.repositories.healthEvents.listIncludingHistory(identity.householdId)).items).toHaveLength(1);
  const old = await database.agentRuns.load(identity.householdId, first.run.id); expect(old.progress.receipts).toHaveLength(1); expect(old.progress.receipts[0]?.status).toBe('succeeded');
  const next = await database.agentRuns.load(identity.householdId, secondId);
  const inputs = await database.agentRuns.inputs(next);
  expect(inputs.previousRunReceipts).toHaveLength(1);
  await expect(database.agentRuns.services(old).unitOfWork(async () => 'should not run')).rejects.toMatchObject({ code: 'RUN_SUPERSEDED' });
});
test('业务提交与新消息竞争同一对话锁，版本推进必须等待事务结束', async () => {
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'lock-first', text: '虚构消息' });
  const run = await database.agentRuns.load(identity.householdId, first.run.id);
  let unlock!: () => void, entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { unlock = resolve; });
  const receipt = { receiptRef: 'receipt-test', proposalKey: 'test', action: 'health_event.record', status: 'succeeded' as const, result: { summary: '虚构事务测试' } };
  const action = database.agentRuns.services(run).unitOfWork(async () => { entered(); await gate; return receipt; });
  await ready; let submitted = false;
  const message = ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'lock-second', text: '下一条消息' }).then(value => { submitted = true; return value; });
  await new Promise(resolve => setTimeout(resolve, 30)); expect(submitted).toBe(false); unlock();
  await action; await message;
  expect((await database.agentRuns.load(identity.householdId, first.run.id)).progress.receipts).toHaveLength(1);
});

test('只读工具调用保留有界参数、结果和新鲜度审计', async () => {
  const { AgentToolRegistry } = await import('../../../../packages/application/src/tools/registry'); const { Type } = await import('@sinclair/typebox');
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore), tools = new AgentToolRegistry();
  tools.register({ name: 'synthetic.read', version: 1, sideEffect: 'read_only', inputSchema: Type.Object({}, { additionalProperties: false }), outputSchema: Type.Object({ count: Type.Integer() }, { additionalProperties: false }), async execute() { return { data: { count: 1 }, evidenceRefs: [], validUntil: '2099-01-01T00:00:00Z' }; } });
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'tool-audit', text: '虚构查询' });
  let turn = 0; const model: ModelEngine = { async invoke() { return ++turn === 1 ? { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'tool_requests', requests: [{ requestKey: 'query', tool: 'synthetic.read', toolVersion: 1, arguments: {}, reasonCode: 'lookup' }] } : response; } };
  expect(await new AgentRunCoordinator({ store: database.agentRuns, model, tools }).execute(identity.householdId, first.run.id)).toEqual({ status: 'completed' });
  const calls = (await database.repositories.toolCalls.listIncludingHistory(identity.householdId)).items;
  expect(calls).toHaveLength(1); expect(calls[0]).toMatchObject({ runId: first.run.id, toolName: 'synthetic.read', status: 'succeeded', resultJson: { data: { count: 1 } } });
});

test('I7 旧执行器等待对话锁时被接管，事务内fencing拒绝其写入和终态变更', async () => {
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'lease', text: '虚构租约竞争' });
  const run = await database.agentRuns.load(identity.householdId, first.run.id);
  const task = (await database.repositories.taskRecords.listIncludingHistory(identity.householdId)).items[0]!;
  await context.query("UPDATE task_records SET status='running', lease_worker_id='worker-old', lease_version=1, lease_expires_at=now()+interval '1 minute' WHERE id=$1", [task.id]);
  const old = { ...run, lease: { taskRecordId: task.id, workerId: 'worker-old', version: 1 } };
  let release!: () => void, ready!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), entered = new Promise<void>(resolve => { ready = resolve; });
  const blocker = context.transaction(async tx => { await tx.query('SELECT id FROM conversations WHERE id=$1 FOR UPDATE', [run.conversationId]); ready(); await gate; });
  await entered;
  let callback = false;
  const write = database.agentRuns.services(old).unitOfWork(async () => { callback = true; return { receiptRef: 'lease-test', proposalKey: 'test', action: 'health_event.record', status: 'succeeded' as const }; }).then(() => 'wrote', error => error.code as string);
  await new Promise(resolve => setTimeout(resolve, 20));
  await context.query("UPDATE task_records SET lease_worker_id='worker-new', lease_version=2 WHERE id=$1", [task.id]); release(); await blocker;
  expect(await write).toBe('STALE_TASK_LEASE'); expect(callback).toBe(false);
  await expect(database.agentRuns.transition(old, 'failed_terminal', 'old_worker')).rejects.toMatchObject({ code: 'STALE_TASK_LEASE' });
  expect((await database.agentRuns.load(identity.householdId, first.run.id)).status).toBe('queued');
});

test('I4 动作建议、执行尝试和最终回复引用均持久保存，旧回执对象可被新Run更正', async () => {
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'audit-action', text: '记录虚构健康事件' });
  const model: ModelEngine = { async invoke(_run, request) {
    if (request.purpose === 'decide_next_step') return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: [{ proposalKey: 'event', action: 'health_event.record', actionVersion: 1, sourceRefs: [request.messages[0]!.evidenceRef], payload: { relatedMemberRefs: [request.members[0]!.memberRef], eventKind: 'daily_health', occurredAt: { originalExpression: '今天', precision: 'day' }, eventState: 'occurred', statementKind: 'family_report', detailsSchemaVersion: 1, details: { text: '虚构状态' } } }] };
    return { ...response, message: { ...response.message, receiptRefs: request.priorReceipts.map(receipt => receipt.receiptRef), evidenceRefs: [request.messages[0]!.evidenceRef] } };
  } };
  expect(await new AgentRunCoordinator({ store: database.agentRuns, model }).execute(identity.householdId, first.run.id)).toEqual({ status: 'completed' });
  const proposals = (await database.repositories.actionProposals.listIncludingHistory(identity.householdId)).items;
  const executions = (await database.repositories.actionExecutions.listIncludingHistory(identity.householdId)).items;
  expect(proposals).toHaveLength(1); expect(proposals[0]).toMatchObject({ validationStatus: 'valid', operatorMemberId: identity.operatorMemberId });
  expect(executions).toHaveLength(1); expect(executions[0]).toMatchObject({ status: 'succeeded', businessRecordId: (await database.repositories.healthEvents.listIncludingHistory(identity.householdId)).items[0]?.id });
  const persisted = await database.agentRuns.load(identity.householdId, first.run.id);
  expect(persisted.progress.finalResponse?.message.receiptRefs).toHaveLength(1); expect(persisted.progress.finalResponse?.message.evidenceRefs).toHaveLength(1);
});

test('I8 新Run以旧回执临时对象更正同一事件主体，不新增重复事件', async () => {
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const child = await database.repositories.members.create(identity.householdId, { memberKind: 'managed', role: 'member', displayName: '虚构儿童', preferredName: '虚构儿童', status: 'active' });
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'subject-a', text: '记录虚构健康事件' }); let nextId = '';
  const model: ModelEngine = { async invoke(_run, request) {
    if (request.purpose === 'compose_final_response') {
      nextId = (await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'subject-b', text: '刚才主体应该是虚构儿童' })).run.id;
      return { ...response, message: { ...response.message, receiptRefs: request.priorReceipts.map(item => item.receiptRef) } };
    }
    return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: [{ proposalKey: 'record', action: 'health_event.record', actionVersion: 1, sourceRefs: [request.messages[0]!.evidenceRef], payload: { relatedMemberRefs: [request.members[0]!.memberRef], eventKind: 'daily_health', occurredAt: { originalExpression: '今天', precision: 'day' }, eventState: 'occurred', statementKind: 'family_report', detailsSchemaVersion: 1, details: { text: '虚构记录' } } }] };
  } };
  expect(await new AgentRunCoordinator({ store: database.agentRuns, model }).execute(identity.householdId, first.run.id)).toEqual({ status: 'superseded' });
  const correction: ModelEngine = { async invoke(_run, request) {
    if (request.purpose === 'compose_final_response') return { ...response, message: { ...response.message, receiptRefs: [...request.priorReceipts.map(item => item.receiptRef), ...request.previousRunReceipts!.map(item => item.receiptRef)] } };
    const receipt = request.previousRunReceipts![0]!;
    return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: [{ proposalKey: 'correct', action: 'health_event.correct', actionVersion: 1, sourceRefs: [request.messages.at(-1)!.evidenceRef], payload: { target: { targetRef: receipt.result!.objectRef!, expectedVersion: receipt.result!.currentVersion! }, correctionReason: '用户明确更正主体', replace: { relatedMemberRefs: [request.members.find(member => member.label === '虚构儿童')!.memberRef] } } }] };
  } };
  expect(await new AgentRunCoordinator({ store: database.agentRuns, model: correction }).execute(identity.householdId, nextId)).toEqual({ status: 'completed' });
  const events = (await database.repositories.healthEvents.listIncludingHistory(identity.householdId)).items;
  expect(events.filter(event => event.confirmationStatus === 'effective')).toHaveLength(1);
  const oldEvent = events.find(event => event.confirmationStatus === 'withdrawn')!; expect(oldEvent.currentRevisionNo).toBe(2);
  expect(oldEvent.supersededByEventId).toBe(events.find(event => event.confirmationStatus === 'effective')?.id);
  expect((await database.repositories.healthEventRelations.listIncludingHistory(identity.householdId)).items).toEqual([expect.objectContaining({ relationKind: 'corrects', toEventId: oldEvent.id })]);
  const relations = (await database.repositories.healthEventMembers.listIncludingHistory(identity.householdId)).items;
  expect(relations.some(item => item.memberId === child.id)).toBe(true);
  const stored = await database.agentRuns.load(identity.householdId, nextId);
  expect(stored.progress.finalResponse?.message.receiptRefs).toHaveLength(2);
});

test('C1 真实数据库部分确认崩溃恢复固定A/B/C映射，只批准原计划A和B', async () => {
  const { SafeError } = await import('@home-health/contracts');
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore);
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'three-candidates', text: '三条虚构关键健康事实' });
  const candidates: ModelEngine = { async invoke(_run, request) {
    if (request.purpose === 'compose_final_response') return { ...response, message: { ...response.message, receiptRefs: request.priorReceipts.map(item => item.receiptRef) } };
    return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: ['A', 'B', 'C'].map(key => ({ proposalKey: key, action: 'memory.propose' as const, actionVersion: 1 as const, sourceRefs: [request.messages[0]!.evidenceRef], payload: { relatedMemberRefs: [request.members[0]!.memberRef], memoryKind: 'health_fact' as const, sensitivity: 'critical' as const, contentSchemaVersion: 1 as const, content: { fieldType: 'allergy', text: `虚构候选${key}` } } })) };
  } };
  await new AgentRunCoordinator({ store: database.agentRuns, model: candidates }).execute(identity.householdId, first.run.id);
  const pendingBefore = (await database.repositories.confirmationRequests.listIncludingHistory(identity.householdId)).items.sort((a,b) => a.id.localeCompare(b.id)); expect(pendingBefore).toHaveLength(3);
  const confirmRun = (await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'approve-two', text: '确认前两项' })).run;
  let crash = true;
  const store = { ...database.agentRuns, async actionFinished(...args: Parameters<NonNullable<typeof database.agentRuns.actionFinished>>) { await database.agentRuns.actionFinished!(...args); if (crash) { crash = false; throw new SafeError({ code: 'SIMULATED_CRASH', category: 'internal', retryable: true, userMessage: '虚构崩溃' }); } } };
  const confirmation: ModelEngine = { async invoke(_run, request) {
    if (request.purpose === 'compose_final_response') return { ...response, message: { ...response.message, receiptRefs: request.priorReceipts.map(item => item.receiptRef) } };
    return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: request.pendingConfirmations.slice(0, 2).map((item, i) => ({ proposalKey: `approve-${i}`, action: 'confirmation.resolve' as const, actionVersion: 1 as const, sourceRefs: [request.messages.at(-1)!.evidenceRef], payload: { confirmationRef: item.confirmationRef, decision: 'approve' as const } })) };
  } };
  const coordinator = new AgentRunCoordinator({ store, model: confirmation });
  expect(await coordinator.execute(identity.householdId, confirmRun.id)).toEqual({ status: 'failed_retryable' });
  expect((await database.repositories.confirmationRequests.findByIdIncludingHistory(identity.householdId, pendingBefore[0]!.id))?.status).toBe('confirmed');
  expect(await coordinator.execute(identity.householdId, confirmRun.id)).toEqual({ status: 'completed' });
  const after = (await database.repositories.confirmationRequests.listIncludingHistory(identity.householdId)).items.sort((a,b) => a.id.localeCompare(b.id));
  expect(after.map(item => item.status)).toEqual(['confirmed', 'confirmed', 'pending']);
  const executions = (await database.repositories.actionExecutions.listIncludingHistory(identity.householdId)).items.filter(item => item.status === 'succeeded'); expect(executions).toHaveLength(2);
});

test('I4 工具复用和非协作取消都保存独立attempt，来源保存真实ID', async () => {
  const { AgentToolRegistry } = await import('../../../../packages/application/src/tools/registry'); const { Type } = await import('@sinclair/typebox');
  const identity = await setup(), ingress = createReliableMessageIngress(database.messageStore), tools = new AgentToolRegistry(); let actualCalls = 0;
  tools.register({ name: 'audit.read', version: 1, sideEffect: 'read_only', inputSchema: Type.Object({}, { additionalProperties: false }), outputSchema: Type.Object({ count: Type.Integer() }, { additionalProperties: false }), async execute() { actualCalls++; return { data: { count: 1 }, evidenceRefs: ['evidence-1'] }; } });
  const first = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'reuse', text: '虚构查询来源' }); let turn = 0;
  const model: ModelEngine = { async invoke() { return ++turn <= 2 ? { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'tool_requests', requests: [{ requestKey: `query-${turn}`, tool: 'audit.read', toolVersion: 1, arguments: {}, reasonCode: 'lookup' }] } : response; } };
  expect(await new AgentRunCoordinator({ store: database.agentRuns, model, tools }).execute(identity.householdId, first.run.id)).toEqual({ status: 'completed' });
  const calls = (await database.repositories.toolCalls.listIncludingHistory(identity.householdId)).items;
  expect(calls).toHaveLength(2); expect(actualCalls).toBe(1); expect(calls[1]?.freshnessJson).toMatchObject({ reused: true });
  const source = (await database.repositories.sourceItems.listIncludingHistory(identity.householdId)).items[0]!;
  expect(calls[0]?.sourceIdsJson).toEqual([source.id]);
  const next = await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'cancel-tool', text: '取消虚构工具' });
  const hanging = new AgentToolRegistry(); hanging.register({ name: 'audit.hang', version: 1, sideEffect: 'read_only', inputSchema: Type.Object({}, { additionalProperties: false }), outputSchema: Type.Object({}), async execute() { await ingress.submit(identity, { schemaVersion: 1, clientMessageKey: 'interrupt-hang', text: '下一条消息' }); return new Promise(() => {}); } });
  const cancelled = await new AgentRunCoordinator({ store: database.agentRuns, tools: hanging, pollIntervalMs: 5, model: { async invoke() { return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'tool_requests', requests: [{ requestKey: 'hang', tool: 'audit.hang', toolVersion: 1, arguments: {}, reasonCode: 'test' }] }; } } }).execute(identity.householdId, next.run.id);
  expect(cancelled.status).toBe('superseded');
  const cancelledCalls = (await database.repositories.toolCalls.listIncludingHistory(identity.householdId)).items.filter(call => call.runId === next.run.id);
  expect(cancelledCalls).toHaveLength(1); expect(cancelledCalls[0]?.status).toBe('cancelled');
});

test('I4 被拒绝的模型身份伪造建议仍有proposal校验审计，不能生成execution', async () => {
  const identity = await setup(), first = await createReliableMessageIngress(database.messageStore).submit(identity, { schemaVersion: 1, clientMessageKey: 'rejected-proposal', text: '虚构输入' });
  const model = { async invoke() { return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: [{ action: 'health_event.record', operatorMemberId: identity.operatorMemberId }] }; } } as unknown as ModelEngine;
  expect(await new AgentRunCoordinator({ store: database.agentRuns, model }).execute(identity.householdId, first.run.id)).toEqual({ status: 'failed_terminal' });
  const proposals = (await database.repositories.actionProposals.listIncludingHistory(identity.householdId)).items;
  expect(proposals).toHaveLength(1); expect(proposals[0]?.validationStatus).toBe('rejected');
  expect((await database.repositories.actionExecutions.listIncludingHistory(identity.householdId)).items).toHaveLength(0);
});

test('R5 提案审计提交后检查点前崩溃，重试复用提案并保留两次模型关联', async () => {
  const { SafeError } = await import('@home-health/contracts');
  const identity = await setup(), first = await createReliableMessageIngress(database.messageStore).submit(identity, { schemaVersion: 1, clientMessageKey: 'proposal-crash', text: '虚构健康记录' });
  let crash = true;
  const store = { ...database.agentRuns, async recordModelOutput(...args: Parameters<NonNullable<typeof database.agentRuns.recordModelOutput>>) { await database.agentRuns.recordModelOutput!(...args); if (crash) { crash = false; throw new SafeError({ code: 'SIMULATED_AUDIT_CRASH', category: 'internal', retryable: true, userMessage: '虚构崩溃' }); } } };
  const model: ModelEngine = { async invoke(_run, request) {
    if (request.purpose === 'compose_final_response') return { ...response, message: { ...response.message, receiptRefs: request.priorReceipts.map(item => item.receiptRef) } };
    return { protocol: MODEL_TURN_PROTOCOL, schemaVersion: 1, kind: 'action_proposals', proposals: [{ proposalKey: 'record', action: 'health_event.record', actionVersion: 1, sourceRefs: [request.messages[0]!.evidenceRef], payload: { relatedMemberRefs: [request.members[0]!.memberRef], eventKind: 'daily_health', occurredAt: { originalExpression: '今天', precision: 'day' }, eventState: 'occurred', statementKind: 'family_report', detailsSchemaVersion: 1, details: { text: '虚构记录' } } }] };
  } };
  const coordinator = new AgentRunCoordinator({ store, model });
  expect(await coordinator.execute(identity.householdId, first.run.id)).toEqual({ status: 'failed_retryable' });
  expect((await database.agentRuns.load(identity.householdId, first.run.id)).progress.proposals).toBeUndefined();
  expect(await coordinator.execute(identity.householdId, first.run.id)).toEqual({ status: 'completed' });
  const proposals = (await database.repositories.actionProposals.listIncludingHistory(identity.householdId)).items;
  expect(proposals).toHaveLength(1);
  const calls = (await database.repositories.modelCalls.listIncludingHistory(identity.householdId)).items.filter(call => call.outputType === 'action_proposals');
  expect(calls).toHaveLength(2);
  expect(proposals[0]?.argumentsJson).toMatchObject({ modelCallIds: calls.map(call => call.id) });
  expect((await database.repositories.actionExecutions.listIncludingHistory(identity.householdId)).items).toHaveLength(1);
  expect((await database.repositories.healthEvents.listIncludingHistory(identity.householdId)).items).toHaveLength(1);
  await coordinator.execute(identity.householdId, first.run.id);
  expect((await database.repositories.healthEvents.listIncludingHistory(identity.householdId)).items).toHaveLength(1);
});
