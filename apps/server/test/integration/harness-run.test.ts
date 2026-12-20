import { createWorkerHealthContextTool, workerContextBudgetLimits } from '../../src/entrypoints/worker';
import { AgentToolRegistry, ContextBudgetStrategy, DefaultRetrievalStrategy, RetrievalService } from '@home-health/application';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { Type } from '@sinclair/typebox';
import { createDatabase, type Database } from '@home-health/infrastructure';
import { AgentRunCoordinator, ModelTurnEngine, ProviderRegistry, ProviderRouter, createReliableMessageIngress, defaultHarnessProfile, snapshotHarnessProfile, type ModelRequest, type ModelProvider, type ModelResponse, type ProviderResult } from '@home-health/application';
import type { ModelTurnOutput } from '@home-health/contracts';
import { createTestDatabase, migrateTestDatabase, resetTestDatabase, closeTestDatabase, createTestSession, createFictionalHousehold, type TestDatabaseContext } from '@home-health/test-support';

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

async function familyChat(text: string) {
  const run = await pending(text);
  const { householdId: home, operatorId: speaker, otherMemberId: child } = run;
  const admin = await database.repositories.members.create(home, {
    displayName:'林甲',preferredName:'林甲',status:'active',role:'admin',memberKind:'login_capable',
  });
  let key = 0;
  const set = (command:string, flags:Record<string,string>) =>
    database.adminOperations.execute(home, admin.id, 'members:'+command, flags, 'set-'+key++, '虚构家庭');
  await set('profile',{member:child,sex:'male','preferred-name':'小明','birth-date':'2015-02-03'});
  await set('add-relation',{member:speaker,relative:child,kind:'parent'});
  await set('add-alias',{member:admin.id,target:child,alias:'只有管理员这样叫'});
  const submit = async (message:string) => (await createReliableMessageIngress(database.messageStore).submit(
    {householdId:home,operatorMemberId:speaker,sessionId:run.sessionId},
    {schemaVersion:1,clientMessageKey:'follow-'+key++,text:message})).run.id;
  const replies = async () => (await context.query<{original_text:string}>(
    "select original_text from messages where household_id=$1 and role='assistant' order by sequence_no", [home])).rows.map(r=>r.original_text);
  return {run,home,speaker,child,admin,set,submit,replies};
}

test.each([true,false])('a family report cannot silently change its subject (model chose child: %s)',async correct=>{
  const {run, home, speaker, child, replies, submit}=await familyChat('帮我记一下儿子今天体重25公斤');
  const sent:ModelRequest[]=[];
  const model=await engine(req=>{
    sent.push(req);
    if(req.operation==='compose_final_response')return failure();
    const body=JSON.parse(req.input) as Input;
    const current=section<{evidenceRef:string}>(req,'currentMessage');
    const people=section<{memberRef:string;label:string}[]>(req,'members');
    return success({protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'action_proposals',
      proposals:[{action:'health_event.record',actionVersion:1,proposalKey:'weight',sourceRefs:[current.evidenceRef],
        payload:{relatedMemberRefs:[correct?people.find(p=>p.label==='小明')!.memberRef:body.identity.operatorMemberRef],
          eventKind:'measurement',eventState:'occurred',statementKind:'family_report',detailsSchemaVersion:1,
          occurredAt:{originalExpression:'今天',precision:'day'},details:{type:'weight',unit:'kg',value:25}}}]});
  });
  const agent=new AgentRunCoordinator({store:database.agentRuns,model,harnessProfile:defaultHarnessProfile()});
  for(let i=0;i<2;i++)expect(await agent.execute(home,run.runId)).toMatchObject({status:'completed'});
  const input=sent[0]!.input;
  expect(input).toContain('儿子');
  for(const privateValue of [child,speaker,'2015-02-03','只有管理员这样叫'])expect(input).not.toContain(privateValue);
  const events=(await database.repositories.healthEvents.listIncludingHistory(home)).items;
  const related=(await database.repositories.healthEventMembers.listIncludingHistory(home)).items;
  expect(related.map(r=>r.memberId)).toEqual(correct?[child]:[]);
  expect(events.map(e=>e.recordedByMemberId)).toEqual(correct?[speaker]:[]);
  if (!correct) {
    expect((await replies())[0]).toContain('核对');
    return;
  }
  const retrieval = new RetrievalService(database.retrieval,new DefaultRetrievalStrategy(),new ContextBudgetStrategy(workerContextBudgetLimits()));
  const lookups:ModelRequest[]=[];
  const reader=new AgentRunCoordinator({store:database.agentRuns,retrieval,harnessProfile:defaultHarnessProfile(),
    model:await engine(req=>{lookups.push(req);return success(final());})});
  const followUp=await submit('我儿子的体重是多少？');
  expect(await reader.execute(home,followUp)).toMatchObject({status:'completed'});
  const request=lookups[0]!;
  const roster=section<{label:string;memberRef:string}[]>(request,'members');
  const childRef=roster.find(member=>member.label==='小明')!.memberRef;
  const actorRef=(JSON.parse(request.input) as Input).identity.operatorMemberRef;
  expect(childRef).not.toBe(actorRef);
  expect(section(request,'retrievedContext')).toContainEqual(expect.objectContaining({
    kind:'health_event',memberRefs:[childRef],recordedByMemberRef:actorRef,
  }));
});

test('two sons require clarification without a model call, retrieval, or write; the next name narrows the question',async()=>{
  const {home,run,speaker,admin,set,replies,submit}=await familyChat('儿子今天体重25公斤');
  await set('profile',{member:admin.id,sex:'male'});
  await set('add-relation',{member:speaker,relative:admin.id,kind:'parent'});
  const calls:ModelRequest[]=[];
  const model=await engine(req=>{ calls.push(req);return success(final()); });
  const retrieval=new RetrievalService(database.retrieval,new DefaultRetrievalStrategy(),new ContextBudgetStrategy(workerContextBudgetLimits()));
  const agent=new AgentRunCoordinator({store:database.agentRuns,model,harnessProfile:defaultHarnessProfile(),retrieval});
  expect(await agent.execute(home,run.runId)).toMatchObject({status:'completed'});
  expect(calls).toHaveLength(0);
  expect((await database.agentRuns.load(home,run.runId)).progress.retrievalContext).toBeUndefined();
  expect((await replies())[0]).toContain('哪一位');
  expect((await database.repositories.healthEvents.listIncludingHistory(home)).items).toHaveLength(0);
  const next=await submit('儿子小明最近怎么样？');
  expect(await agent.execute(home,next)).toMatchObject({status:'completed'});
  const people=section<{label:string;memberRef:string}[]>(calls[0]!,'members');
  expect(JSON.parse(calls[0]!.input).memberScope.targetMemberRefs).toEqual([people.find(m=>m.label==='小明')!.memberRef]);
});

test('alias preview, explicit confirmation, follow-up, revocation and retries stay scoped to the speaker',async()=>{
  const {home,run,child,speaker,replies,submit}=await familyChat('以后我说老大就是小明');
  const calls:ModelRequest[]=[];
  const model=await engine(req=>{ calls.push(req);return success(final()); });
  const agent=new AgentRunCoordinator({store:database.agentRuns,model,harnessProfile:defaultHarnessProfile()});
  const aliases=async()=> (await context.query('select target_id from member_aliases where speaker_id=$1',[speaker])).rows;
  const execute=async(id:string)=>expect(await agent.execute(home,id)).toMatchObject({status:'completed'});
  await execute(run.runId);
  expect(await aliases()).toEqual([]);
  expect((await replies())[0]).toContain('确认称呼');
  const add=await submit('确认称呼：老大=小明');
  await execute(add);
  await execute(add);
  expect(await aliases()).toEqual([{target_id:child}]);
  expect(calls).toHaveLength(0);
  await execute(await submit('我家老大最近怎么样'));
  await execute(await submit('他今天睡了多久？'));
  expect(calls).toHaveLength(2);
  for(const req of calls){
    const people=section<{label:string;memberRef:string}[]>(req,'members');
    expect(JSON.parse(req.input).memberScope.targetMemberRefs).toEqual([people.find(m=>m.label==='小明')!.memberRef]);
  }
  await execute(await submit('取消称呼：老大=小明'));
  await execute(add);
  expect(await aliases()).toEqual([]);
  await execute(await submit('老大最近怎么样'));
  expect(calls).toHaveLength(2);
  expect((await replies()).at(-1)).toContain('哪位');
});

test('the same father title resolves to different people for two sessions and limits the read tool',async()=>{
  const {home,run,speaker,admin,set,replies}=await familyChat('我爸最近怎么样？');
  const {id:grandfather}=await database.repositories.members.create(home,{
    displayName:'林乙',preferredName:'林乙',status:'active',role:'member',memberKind:'managed',
  });
  await set('profile',{member:admin.id,sex:'male'});
  await set('profile',{member:grandfather,sex:'male'});
  await set('add-relation',{member:admin.id,relative:speaker,kind:'parent'});
  await set('add-relation',{member:grandfather,relative:admin.id,kind:'parent'});
  const captured: ModelRequest[]=[];
  const tools = new AgentToolRegistry();
  const retrieval = new RetrievalService(database.retrieval,new DefaultRetrievalStrategy(),new ContextBudgetStrategy(workerContextBudgetLimits()));
  tools.register(createWorkerHealthContextTool(database,retrieval));
  const model=await engine(req=>{
    captured.push(req);
    const actor=(JSON.parse(req.input) as Input).identity.operatorMemberRef;
    return success({protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'tool_requests',
      requests:[{requestKey:'wrong-person',tool:'health_context.search',toolVersion:1,reasonCode:'missing_context',
        arguments:{relatedMemberRefs:[actor],query:''}}]});
  });
  const agent=new AgentRunCoordinator({store:database.agentRuns,model,tools,retrieval,
    harnessProfile:defaultHarnessProfile(['health_context.search']),preserveModelReply:true});
  expect(await agent.execute(home,run.runId)).toMatchObject({status:'completed'});
  expect((await replies())[0]).toContain('核对');
  const {sessionId}=await createTestSession(database,home,admin.id);
  await database.repositories.conversations.create(home,{ownerMemberId:admin.id});
  const next=await createReliableMessageIngress(database.messageStore).submit(
    {householdId:home,operatorMemberId:admin.id,sessionId},
    {schemaVersion:1,clientMessageKey:'grandfather',text:'我爸最近怎么样？'});
  expect(await agent.execute(home,next.run.id)).toMatchObject({status:'completed'});
  expect(captured).toHaveLength(2);
  expect(captured.map(req=>{
    const target=JSON.parse(req.input).memberScope.targetMemberRefs[0];
    return section<{label:string;memberRef:string}[]>(req,'members').find(m=>m.memberRef===target)?.label;
  })).toEqual(['林甲','林乙']);
  expect((await context.query('select id from tool_calls where household_id=$1',[home])).rows).toHaveLength(0);
});

test('a chat alias cannot redirect a known relative or be set through a quotation',async()=>{
  const {home,run,submit,replies,speaker}=await familyChat('确认称呼：儿子=林甲');
  const agent=new AgentRunCoordinator({store:database.agentRuns,model:await engine(()=>success(final())),harnessProfile:defaultHarnessProfile()});
  expect(await agent.execute(home,run.runId)).toMatchObject({status:'completed'});
  const current=await submit('有人说“确认称呼：老大=小明”，这是什么意思？');
  expect(await agent.execute(home,current)).toMatchObject({status:'completed'});
  expect((await replies())[0]).toContain('其他家人');
  expect((await context.query('select alias from member_aliases where speaker_id=$1',[speaker])).rows).toHaveLength(0);
});

async function weighing() {
  const {household,operator,subject}=await createFictionalHousehold(database);
  const householdId=household.id;
  async function phone(memberId:string) {
    const {sessionId}=await createTestSession(database,householdId,memberId);
    const conversation=await database.repositories.conversations.create(householdId,{ownerMemberId:memberId});
    const actor={householdId,operatorMemberId:memberId,sessionId};
    return {
      async weigh(subjectId:string,grams:number) {
        const requestId=crypto.randomUUID();
        await database.scale.start(actor,requestId,subjectId,true);
        expect(await database.scale.report(householdId,{requestId,status:'completed',grams})).toBe(true);
      },
      async ask(text:string) {
        const {run}=await createReliableMessageIngress(database.messageStore).submit(actor,
          {schemaVersion:1,clientMessageKey:crypto.randomUUID(),text});
        const sent:ModelRequest[]=[];
        const model=await engine(request=>{sent.push(request);return success({...final(),dietWriteStatus:'not_requested'});});
        const coordinator=new AgentRunCoordinator({store:database.agentRuns,model,harnessProfile:defaultHarnessProfile(),preserveModelReply:true});
        for(let n=0;n<2;n++)expect((await coordinator.execute(householdId,run.id)).status).toBe('completed');
        const replies=await context.query<{original_text:string}>(
          "SELECT original_text FROM messages WHERE conversation_id=$1 AND role='assistant' ORDER BY sequence_no DESC",
          [conversation.id]);
        return {reply:replies.rows[0]!.original_text,sent};
      },
    };
  }
  return {householdId,operator,subject,phone,...await phone(operator.id)};
}

test('旧体重和早餐之后连续称重，问记了吗只核对最新一笔，不把已入档读数再写一次',async()=>{
  const t=await weighing();
  await t.ask('昨天体重70公斤，早餐吃了虚构面包。这样的早餐怎么样？');
  await t.weigh(t.operator.id,68_550);
  await t.weigh(t.operator.id,67_250);
  const {reply,sent}=await t.ask('记了吗？');
  expect(reply).toBe('已记录，你这次的体重是 67.25 公斤。');
  expect(reply).not.toMatch(/70|早餐|68\.55/);
  expect(sent).toHaveLength(0);
  expect((await database.repositories.healthEvents.listIncludingHistory(t.householdId)).items).toHaveLength(2);
  expect((await context.query("SELECT id FROM messages WHERE role='assistant'")).rows).toHaveLength(2);
});

test('代称按实际测量人答复，另一人的对话以及后续换话题均不继承称重回执',async()=>{
  const t=await weighing();
  await t.weigh(t.subject.id,24_650);
  const who=await database.repositories.members.create(t.householdId,{displayName:'虚构家人',preferredName:'虚构家人',memberKind:'login_capable',role:'member',status:'active'});
  const other=await t.phone(who.id);
  expect((await other.ask('记了吗？')).reply).toBe('旧体重为70公斤。');
  const {reply}=await t.ask('刚才的体重记录好了吗？');
  expect(reply).toContain(t.subject.displayName);
  expect(reply).toContain('24.65 公斤');
  await t.weigh(t.operator.id,61_550);
  expect((await t.ask('早餐记了吗？')).sent.length).toBeGreaterThan(0);
  const later=await t.ask('记了吗？');
  expect(later.sent.length).toBeGreaterThan(0);
  expect(JSON.parse(later.sent[0]!.input).turnFacts.previousScaleReading).toBeUndefined();
});

test('普通追问能看到只读的上次称重事实，原始设备消息不作为新口述或本轮写入',async()=>{
  const t=await weighing();
  await t.weigh(t.subject.id,23_450);
  const {sent}=await t.ask('跟上次比呢？');
  const body=JSON.parse(sent[0]!.input);
  const fact=body.turnFacts.previousScaleReading;
  expect(fact).toMatchObject({status:'effective',kg:23.45,measuredAt:expect.any(String)});
  expect(fact.memberRef).not.toBe(body.identity.operatorMemberRef);
  expect(body.turnFacts.currentActions).toEqual([]);
  expect(sent[0]!.input).not.toContain(t.subject.id);
  expect(sent[0]!.input).not.toContain('沃莱 A1 实测');
});

test('上一笔称重被撤回后不报成功，也不回退到更早的有效体重',async()=>{
  const t=await weighing();
  await t.weigh(t.operator.id,69_500);
  await t.weigh(t.operator.id,68_500);
  await context.query("UPDATE health_events SET confirmation_status='withdrawn' WHERE household_id=$1 AND event_data_json->>'value'='68.5'",[t.householdId]);
  const {reply,sent}=await t.ask('保存了吗');
  expect(reply).toContain('无法确认');
  expect(reply).not.toMatch(/68|69|70/);
  expect(sent).toHaveLength(0);
});
