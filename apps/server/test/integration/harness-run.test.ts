import { createWorkerHealthContextTool, workerContextBudgetLimits } from '../../src/entrypoints/worker';
import { AgentToolRegistry, ContextBudgetStrategy, DefaultRetrievalStrategy, RetrievalService } from '@home-health/application';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { Type } from '@sinclair/typebox';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { AgentRunCoordinator, ModelTurnEngine, ProviderRegistry, ProviderRouter, createReliableMessageIngress, defaultHarnessProfile, snapshotHarnessProfile, type ModelRequest, type ModelProvider, type ModelResponse, type ProviderResult } from '@home-health/application';
import type { ModelTurnOutput } from '@home-health/contracts';
import { createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, createFictionalHousehold, type TestDatabaseContext } from '@home-health/test-support';

let context: TestDatabaseContext, database: Database;
beforeAll(async () => { context = await createTestDatabase(); await migrateTestDatabase(context); database = createDatabase(process.env.TEST_DATABASE_URL!); });
beforeEach(() => resetTestDatabase(context));
afterAll(async () => { await database.close(); await resetTestDatabase(context); await closeTestDatabase(context); });

async function pending(text='请记录虚构午餐：一碗粥。') {
  const { household, operator, subject } = await createFictionalHousehold(database);
  const device = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: '虚构Harness设备', status: 'active' });
  const session = await database.repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: operator.id, credentialHash: 'fictional', expiresAt: new Date('2099-01-01') });
  await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const submitted = await createReliableMessageIngress(database.messageStore).submit({ householdId: household.id, operatorMemberId: operator.id, sessionId: session.id }, { schemaVersion: 1, clientMessageKey: 'harness-fictional', text });
  return { sessionId: session.id, householdId: household.id, runId: submitted.run.id, operatorId: operator.id, otherMemberId: subject.id, messageId: submitted.message.id };
}
const final = (receipts: string[] = []): Extract<ModelTurnOutput, {kind:'final_response'}> => ({ protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response', message: { text: '旧体重为70公斤。', evidenceRefs: [], receiptRefs: receipts } });
function success(output: ModelTurnOutput): ProviderResult<ModelResponse> {
  const at = new Date().toISOString(); return { ok: true, value: { output: JSON.stringify(output) }, metadata: { schemaVersion: 1, providerType: 'model', providerInstance: 'fictional', serviceOrModel: 'fictional', startedAt: at, finishedAt: at, latencyMs: 0 } };
}
function failure(): ProviderResult<ModelResponse> {
  const at = new Date().toISOString(); return { ok: false, error: { category: 'network', code: 'FAKE_NETWORK', retryable: true, switchProviderAllowed: false, safeMessage: '虚构网络失败' }, metadata: { schemaVersion: 1, providerType: 'model', providerInstance: 'fictional', serviceOrModel: 'fictional', startedAt: at, finishedAt: at, latencyMs: 0 } };
}
async function engine(next: (request: ModelRequest) => ProviderResult<ModelResponse>): Promise<ModelTurnEngine> {
  const provider: ModelProvider = { providerType: 'model', async decideNextStep(request) { return next(request); }, async composeFinalResponse(request) { return next(request); } };
  const registry = await ProviderRegistry.build({ registrations: [{ providerType: 'model', adapterName: 'fake-harness', adapterVersion: '1', capabilitiesSchema: Type.Object({}), limitsSchema: Type.Object({}), requiredSecretSlots: [], create: () => provider }], instances: [{ instanceName: 'fictional', providerType: 'model', adapterName: 'fake-harness', enabled: true, serviceOrModel: 'fictional', secretRefs: {}, capabilities: {}, limits: {} }], routes: { model: { preferred: 'fictional', fallbacks: [], retry: { maxAttemptsPerProvider: 1, baseDelayMs: 1, maxDelayMs: 1 }, circuit: { failureThreshold: 5, cooldownMs: 1, probeLimit: 1 } } }, secrets: { async getRequired() { throw new Error('Fake has no secrets'); } } });
  return new ModelTurnEngine(new ProviderRouter({ registry, audit: database.providerCallAudit }), database.agentModelAudit);
}
type Input = { identity: { operatorMemberRef: string }; sections: { name: string; data: unknown }[] };
const section = <T>(request: ModelRequest, name: string) => (JSON.parse(request.input) as Input).sections.find(item => item.name === name)!.data as T;

test('Harness snapshot persists in PostgreSQL and a changed Worker retries the original system prompt', async () => {
  const run = await pending('虚构午餐适合吃粥吗？'), profile = defaultHarnessProfile(); profile.profileVersion = 'frozen-1'; profile.prompts.decision = '原始虚构指令';
  const captured: ModelRequest[] = [];
  const model = await engine(request => { captured.push(request); return captured.length === 1 ? failure() : success({...final(),dietWriteStatus:'not_requested',message:{text:'可以搭配蔬菜和鸡蛋。',evidenceRefs:[],receiptRefs:[]}}); });
  expect(await new AgentRunCoordinator({ store: database.agentRuns, model, harnessProfile: profile }).execute(run.householdId, run.runId)).toMatchObject({ status: 'failed_retryable' });
  const saved = await database.agentRuns.load(run.householdId, run.runId);
  expect(saved.progress.harness?.profileVersion).toBe('frozen-1'); expect(saved.progress.harness?.sha256).toMatch(/^[a-f0-9]{64}$/);
  const changed = defaultHarnessProfile(); changed.profileVersion = 'changed-2'; changed.prompts.decision = '新虚构指令';
  expect(await new AgentRunCoordinator({ store: database.agentRuns, model, harnessProfile: changed }).execute(run.householdId, run.runId)).toMatchObject({ status: 'completed' });
  expect(captured.map(request => request.systemPrompt)).toEqual([expect.stringContaining('原始虚构指令'), expect.stringContaining('原始虚构指令')]);
  expect(section<{ text: string }>(captured[1]!, 'currentMessage').text).toContain('虚构午餐');
  expect((await database.agentRuns.load(run.householdId, run.runId)).progress.harness?.sha256).toBe(saved.progress.harness?.sha256);
});

test('persisted run snapshot cannot be replaced by another valid profile', async () => {
  const run = await pending(), profile = defaultHarnessProfile(), model = await engine(() => failure());
  await new AgentRunCoordinator({ store: database.agentRuns, model, harnessProfile: profile }).execute(run.householdId, run.runId);
  const saved = await database.agentRuns.load(run.householdId, run.runId), changed = defaultHarnessProfile(); changed.profileVersion = 'replacement-2';
  await expect(database.agentRuns.saveProgress(saved, { ...saved.progress, harness: snapshotHarnessProfile(changed) })).rejects.toMatchObject({ code: 'HARNESS_SNAPSHOT_MISMATCH' });
  expect((await database.agentRuns.load(run.householdId, run.runId)).progress.harness?.sha256).toBe(saved.progress.harness?.sha256);
  await database.agentRuns.transition(saved,'composing_response','fictional-finalization');
  await expect(database.agentRuns.saveResponse(saved,final(),{...saved.progress,harness:snapshotHarnessProfile(changed)},'completed')).rejects.toMatchObject({code:'HARNESS_SNAPSHOT_MISMATCH'});
  expect((await database.agentRuns.load(run.householdId,run.runId)).progress.harness?.sha256).toBe(saved.progress.harness?.sha256);
});

test.each(['meal', 'measurement'] as const)('real services preserve %s ownership, sources, confirmation and grounded reply despite final Provider failure', async kind => {
  const report=kind==='meal'?'请记录虚构午餐：一碗粥。':'今天体重70公斤。';
  const run = await pending(report), profile = defaultHarnessProfile(); let decisions = 0;
  const model = await engine(request => {
    if (request.operation === 'compose_final_response') return failure();
    decisions++;
    const body = JSON.parse(request.input) as Input, current = section<{ evidenceRef: string }>(request, 'currentMessage');
    return success({ protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'action_proposals', proposals: [{ proposalKey: 'record', action: 'health_event.record', actionVersion: 1, sourceRefs: [current.evidenceRef], payload: { relatedMemberRefs: [body.identity.operatorMemberRef], eventKind: kind === 'meal' ? 'diet' : 'measurement', occurredAt: { originalExpression: kind==='meal'?'今天午餐':'今天', precision: 'day' }, eventState: 'occurred', statementKind: 'self_report', detailsSchemaVersion: 1, details: kind === 'meal' ? { meal: '午餐', food: '虚构粥', amount: '一碗' } : { type: 'weight', value: 70, unit: 'kg' } } }] });
  });
  const coordinator = new AgentRunCoordinator({ store: database.agentRuns, model, harnessProfile: profile });
  const expected = 'completed';
  expect(await coordinator.execute(run.householdId, run.runId)).toMatchObject({ status: expected });
  expect(await coordinator.execute(run.householdId, run.runId)).toMatchObject({ status: expected }); expect(decisions).toBe(1);
  const events = (await database.repositories.healthEvents.listIncludingHistory(run.householdId)).items;
  expect(events).toHaveLength(1); expect(events[0]!.recordedByMemberId).toBe(run.operatorId);
  expect(events[0]!.confirmationStatus).toBe('effective');
  const related = (await database.repositories.healthEventMembers.listIncludingHistory(run.householdId)).items;
  expect(related.map(item => item.memberId)).toEqual([run.operatorId]); expect(related.map(item => item.memberId)).not.toContain(run.otherMemberId);
  expect((await database.repositories.healthEventSources.listIncludingHistory(run.householdId)).items).toHaveLength(1);
  const messages = (await database.repositories.messages.listIncludingHistory(run.householdId)).items;
  expect(messages.find(message => message.id === run.messageId)?.originalText).toBe(report);
  const reply = messages.find(message => message.role === 'assistant')!.originalText!;
  expect(reply).toContain(kind === 'meal' ? '虚构粥' : '70'); expect(reply).not.toContain('receipt-'); expect(reply).not.toContain('旧体重');
  const second = await createFictionalHousehold(database);
  expect((await database.repositories.healthEvents.listIncludingHistory(second.household.id)).items).toEqual([]);
});

test('reviewing a partial report reuses the first proposal and writes each day once', async () => {
  const run = await pending('昨天体重61.5公斤，今天体重61公斤');
  let decisions = 0;
  const model = await engine(request => {
    if (request.operation === 'compose_final_response') {
      const receipts = section<{receiptRef:string}[]>(request, 'currentReceipts');
      return success(final(receipts.map(item => item.receiptRef)));
    }
    const current = section<{evidenceRef:string}>(request, 'currentMessage');
    const body = JSON.parse(request.input) as Input;
    const days = ['昨天', '今天'].slice(0, ++decisions);
    return success({
      protocol:'home-health-agent/model-turn/v1', schemaVersion:1, kind:'action_proposals',
      proposals:days.map((day,index)=>({
        proposalKey:'weight-'+index, action:'health_event.record' as const, actionVersion:1 as const,
        sourceRefs:[current.evidenceRef], payload:{
          relatedMemberRefs:[body.identity.operatorMemberRef], eventKind:'measurement' as const,
          occurredAt:{originalExpression:day,precision:'day' as const}, eventState:'occurred' as const,
          statementKind:'self_report' as const, detailsSchemaVersion:1 as const,
          details:{type:'weight',value:index ? 61 : 61.5,unit:'kg'}
        }
      }))
    });
  });
  const coordinator = new AgentRunCoordinator({store:database.agentRuns, model, harnessProfile:defaultHarnessProfile(), preserveModelReply:true});
  for (let attempt=0;attempt<2;attempt++) {
    expect(await coordinator.execute(run.householdId,run.runId)).toMatchObject({status:'completed'});
  }
  expect(decisions).toBe(2);
  const audit=await context.query('SELECT validation_status, error_category FROM action_proposals WHERE run_id=$1',[run.runId]);
  expect(audit.rows).toEqual(Array(2).fill({validation_status:'valid',error_category:null}));
  const related=(await database.repositories.healthEventMembers.listIncludingHistory(run.householdId)).items;
  expect(related.map(item=>item.memberId)).toEqual([run.operatorId,run.operatorId]);
});

test.each([false,true])('meal review across a provider retry persists only verified details (repaired=%s)',async repaired=>{
  const run=await pending('今天午餐和昨天一样，还是一碗虚构粥');
  let decisions=0;
  const model=await engine(request=>{
    if(request.operation==='compose_final_response'){
      const receipts=section<{receiptRef:string}[]>(request,'currentReceipts');
      const body=JSON.parse(request.input);
      expect(body.turnFacts.currentActions).toHaveLength(repaired?1:0);
      expect(body.availableActions).toEqual([]);
      const answer=final(receipts.map(item=>item.receiptRef));
      answer.message.text=repaired?'午餐已记下。':'没有记下，午餐具体吃了什么？';
      return success({...answer,dietWriteStatus:repaired?'recorded':'needs_clarification'});
    }
    decisions++;
    if(decisions===2)return failure();
    const body=JSON.parse(request.input);
    if(decisions===3)expect(body.recordingReview).toContain('明细');
    return success({protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[{
      proposalKey:'lunch',action:'health_event.record',actionVersion:1,
      sourceRefs:[section<{evidenceRef:string}>(request,'currentMessage').evidenceRef],
      payload:{relatedMemberRefs:[body.identity.operatorMemberRef],eventKind:'diet',eventState:'occurred',
        statementKind:'self_report',detailsSchemaVersion:1,occurredAt:{precision:'day',originalExpression:'今天午餐'},
        details:repaired&&decisions===3?{items:[{name:'虚构粥',amount:'一碗'}]}:{meal:'午餐',note:'和昨天一样'}}
    }]});
  });
  const agent=new AgentRunCoordinator({store:database.agentRuns,model,harnessProfile:defaultHarnessProfile(),preserveModelReply:true});
  expect(await agent.execute(run.householdId,run.runId)).toMatchObject({status:'failed_retryable'});
  for(let i=0;i<2;i++)expect(await agent.execute(run.householdId,run.runId)).toMatchObject({status:'completed'});
  expect(decisions).toBe(3);
  const audit=await context.query('SELECT validation_status FROM action_proposals WHERE run_id=$1 ORDER BY validation_status',[run.runId]);
  expect(audit.rows.map(row=>row.validation_status)).toEqual(repaired?['rejected','valid']:['rejected']);
  const events=(await database.repositories.healthEvents.listIncludingHistory(run.householdId)).items;
  expect(events).toHaveLength(repaired?1:0);
  const related=(await database.repositories.healthEventMembers.listIncludingHistory(run.householdId)).items;
  expect(related.map(item=>item.memberId)).toEqual(repaired?[run.operatorId]:[]);
});

test('same lunch uses a worker lookup for yesterday and writes today once',async()=>{
  const run=await pending('昨天午餐吃了80克虚构燕麦');
  const retrieval=new RetrievalService(database.retrieval,new DefaultRetrievalStrategy(),new ContextBudgetStrategy(workerContextBudgetLimits()));
  const tools=new AgentToolRegistry();
  tools.register(createWorkerHealthContextTool(database,retrieval));
  let lookups=0;
  const model=await engine(request=>{
    const body=JSON.parse(request.input);
    const current=section<{text:string;evidenceRef:string}>(request,'currentMessage');
    const copy=current.text.startsWith('今天');
    if(request.operation==='compose_final_response'){
      const receipts=section<{receiptRef:string}[]>(request,'currentReceipts');
      const answer=final(receipts.map(item=>item.receiptRef));
      answer.message.text='已记午餐。';
      return success({...answer,dietWriteStatus:'recorded'});
    }
    const actor=body.identity.operatorMemberRef;
    if(copy&&!section<unknown[]>(request,'toolResults').length){
      lookups++;
      return success({protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'tool_requests',requests:[{
        requestKey:'meals',tool:'health_context.search',toolVersion:1,reasonCode:'missing_context',
        arguments:{relatedMemberRefs:[actor],categories:['diet'],query:''}
      }]});
    }
    return success({protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',proposals:[{
      proposalKey:'meal',action:'health_event.record',actionVersion:1,sourceRefs:[current.evidenceRef],
      payload:{eventKind:'diet',eventState:'occurred',statementKind:'self_report',detailsSchemaVersion:1,
        occurredAt:{originalExpression:copy?'今天午餐':'昨天午餐',precision:'day',timezone:body.timeContext.timezone,
          localDate:copy?body.turnFacts.currentDate:body.turnFacts.previousDate},
        relatedMemberRefs:[actor],details:{meal:'午餐',items:[{name:'虚构燕麦',amount:copy?'80g':'80克'}]}}
    }]});
  });
  const agent=new AgentRunCoordinator({store:database.agentRuns,model,tools,retrieval,
    harnessProfile:defaultHarnessProfile(['health_context.search']),preserveModelReply:true});
  expect(await agent.execute(run.householdId,run.runId)).toMatchObject({status:'completed'});
  const next=await createReliableMessageIngress(database.messageStore).submit(
    {householdId:run.householdId,operatorMemberId:run.operatorId,sessionId:run.sessionId},
    {schemaVersion:1,clientMessageKey:'copy-lunch',text:'今天午餐和昨天一样'});
  for(let i=0;i<2;i++)expect(await agent.execute(run.householdId,next.run.id)).toMatchObject({status:'completed'});
  expect(lookups).toBe(1);
  const events=await context.query('SELECT occurred_start_at FROM health_events WHERE household_id=$1',[run.householdId]);
  expect(events.rows).toHaveLength(2);
  expect(new Set(events.rows.map(row=>String(row.occurred_start_at))).size).toBe(2);
});

test.each([
  ['provider_blank_response','JSON 从 { 开始'],
  ['provider_invalid_json','上次 JSON 无法解析'],
  ['provider_invalid_schema','上次字段结构不符合协议'],
])('%s survives worker restart as a retry signal, preserving the dialogue', async (code,hint) => {
  const run = await pending('如果偶尔少睡一小时，会怎样？');
  const captured: ModelRequest[] = [];
  const model = await engine(request => {
    captured.push(request);
    if (captured.length > 1) return success(final());
    const failed = failure();
    if (!failed.ok) failed.error = {...failed.error,category:'invalid_response',code};
    return failed;
  });
  const execute = () => new AgentRunCoordinator({store:database.agentRuns,model,
    preserveModelReply:true,harnessProfile:defaultHarnessProfile()}).execute(run.householdId,run.runId);
  expect(await execute()).toEqual({status:'failed_retryable'});
  expect((await database.agentRuns.load(run.householdId,run.runId)).progress.attemptErrors?.at(-1)?.code).toBe(code);
  expect(await execute()).toEqual({status:'completed'});
  expect(captured).toHaveLength(2);
  expect(captured[1]!.dialogue).toEqual(captured[0]!.dialogue);
  expect(captured[1]!.systemPrompt).toContain(hint);
  expect(captured[0]!.systemPrompt).not.toContain(hint);
});
