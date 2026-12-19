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
  return { householdId: household.id, runId: submitted.run.id, operatorId: operator.id, otherMemberId: subject.id, messageId: submitted.message.id };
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
