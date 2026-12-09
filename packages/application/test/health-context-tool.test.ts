import { expect, test } from 'vitest';
import { parseOrThrow } from '../../contracts/src/common';
import { createHealthContextTool } from '../src/tools/health-context';
import { AgentToolRegistry, type ReadOnlyToolContext } from '../src/tools/registry';
import { ToolExecutor } from '../src/tools/executor';
import { ContextBudgetStrategy } from '../src/retrieval/budget';
import { DefaultRetrievalStrategy } from '../src/retrieval/strategy';
import { RetrievalService } from '../src/retrieval/service';
import type { RetrievalCandidate, RetrievalDetail, RetrievalIntent, RetrievalRepository } from '../src/retrieval/types';
import { runContext } from './support/agent';
import { IDS } from './support/fake-unit-of-work';

const context: ReadOnlyToolContext = { householdId: IDS.household, operatorMemberId: IDS.actor, signal: new AbortController().signal, deadlineAt: new Date('2099-01-01'), resolveUrlRef: () => '' };
const candidate = (overrides: Partial<RetrievalCandidate> = {}): RetrievalCandidate => ({ id: 'event-1', householdId: IDS.household, memberIds: [IDS.child], kind: 'health_event', category: 'measurement', confirmationStatus: 'effective', householdEvent: false, currentVersion: 1, priority: 10, normalizedText: '虚构体重记录', occurredAt: '2026-12-06T16:00:00.000Z', timePrecision: 'day', timezone: 'Asia/Shanghai', ...overrides });
function setup(details: RetrievalDetail[] = [{ candidate: candidate(), text: '虚构体重记录', evidenceSourceIds: [IDS.source], structuredData: { value: 17, unit: 'kg' }, sourceEvidence: [{ sourceId: IDS.source, excerpt: '私有原始聊天正文' }] }]) {
  const intents: RetrievalIntent[] = [];
  const repository: RetrievalRepository = {
    async search(intent) { intents.push(intent); return { items: details.map(item => item.candidate), hasMore: false }; },
    async expand(_householdId, ids) { return { items: details.filter(item => ids.includes(item.candidate.id)), hasMore: false }; },
  };
  const retrieval = new RetrievalService(repository, new DefaultRetrievalStrategy(), new ContextBudgetStrategy({ maxCandidates: 50, maxDetails: 20, maxBytes: 1_000_000, maxTokens: 1_000_000 }));
  const tool = createHealthContextTool({ retrieval, listMembers: async householdId => householdId === IDS.household ? [{ id: IDS.actor, label: '虚构成人' }, { id: IDS.child, label: '虚构儿童' }] : [] });
  return { tool, intents };
}

test('健康查询使用服务端家庭、绝对时间与类别，并返回当地日期而不带他人原始聊天', async () => {
  const { tool, intents } = setup();
  const result = await tool.execute({ relatedMemberRefs: [IDS.child], query: '体重', from: '2026-12-07T00:00:00+08:00', to: '2026-12-08T00:00:00+08:00', categories: ['measurement'] }, context);
  expect(intents[0]).toMatchObject({ householdId: IDS.household, targetMemberIds: [IDS.child], queryText: '体重', from: '2026-12-06T16:00:00.000Z', to: '2026-12-07T16:00:00.000Z', categories: ['measurement'], partitions: ['effective'] });
  expect(result.data).toMatchObject({ records: [{ members: ['虚构儿童'], localDate: '2026-12-07', timePrecision: 'day', timezone: 'Asia/Shanghai', details: { value: 17, unit: 'kg' }, sourceCount: 1 }], coverage: { includedCount: 1, truncated: false } });
  expect(JSON.stringify(result.data)).not.toContain('私有原始聊天正文');
  expect(JSON.stringify(result.data)).not.toContain(IDS.source);
  expect(() => parseOrThrow(tool.outputSchema, result.data)).not.toThrow();
});

test('拒绝家庭外成员和客户端自报家庭，不能默默查询登录者', async () => {
  const { tool, intents } = setup();
  await expect(tool.execute({ relatedMemberRefs: ['other-household-member'], query: '' }, context)).rejects.toThrow();
  await expect(tool.execute({ relatedMemberRefs: [IDS.child], query: '', householdId: 'other' }, context)).rejects.toThrow();
  await expect(tool.execute({ relatedMemberRefs: [], query: '' }, context)).rejects.toThrow();
  expect(intents).toHaveLength(0);
});

test('反向、相等和无效日期拒绝执行查询', async () => {
  const { tool, intents } = setup();
  for (const from of ['2026-12-08T00:00:00Z', '2026-12-07T00:00:00Z', '2026-02-30T00:00:00+08:00', '昨天']) {
    await expect(tool.execute({ relatedMemberRefs: [IDS.child], query: '', from, to: '2026-12-07T00:00:00Z' }, context)).rejects.toThrow();
  }
  expect(intents).toHaveLength(0);
});

test('工具不泄露检索仓库误返回的其他家庭记录', async () => {
  const details = [candidate(), candidate({ id: 'foreign-record', householdId: 'another-household' })].map(value => ({ candidate: value, text: value.id, evidenceSourceIds: [IDS.source] }));
  const { tool } = setup(details);
  const result = await tool.execute({ relatedMemberRefs: [IDS.child], query: '' }, context);
  expect((result.data as { records: unknown[] }).records).toHaveLength(1);
  expect(JSON.stringify(result.data)).not.toContain('foreign-record');
});

test('具体日期查询不把上界、未知日期、待确认及其他成员记录算进结果', async () => {
  const unknown = { ...candidate(), id: 'unknown' }; delete unknown.occurredAt;
  const details = [candidate(), candidate({ id: 'upper', occurredAt: '2026-12-07T16:00:00.000Z' }), unknown, candidate({ id: 'pending', confirmationStatus: 'pending_confirmation' }), candidate({ id: 'other', memberIds: [IDS.actor] })].map(value => ({ candidate: value, text: value.id, evidenceSourceIds: [IDS.source] }));
  const { tool } = setup(details);
  const result = await tool.execute({ relatedMemberRefs: [IDS.child], query: '', from: '2026-12-06T16:00:00Z', to: '2026-12-07T16:00:00Z' }, context);
  expect(result.data).toMatchObject({ records: [{ text: 'event-1' }] });
  expect((result.data as { records: unknown[] }).records).toHaveLength(1);
});

test('结果整体限制在 6KB 内并明确说明裁剪，不发送截断的事实', async () => {
  const details = Array.from({ length: 20 }, (_, index) => ({ candidate: candidate({ id: `event-${index}` }), text: '虚构'.repeat(600), evidenceSourceIds: [IDS.source] }));
  const { tool } = setup(details);
  const result = await tool.execute({ relatedMemberRefs: [IDS.child], query: '' }, context);
  expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(6_000);
  expect(result.data).toMatchObject({ coverage: { truncated: true, truncationReasons: expect.arrayContaining(['tool_output_budget']) } });
  const records = (result.data as { records: { text: string }[] }).records;
  expect(records.length).toBeGreaterThan(0);
  expect(records.every(record => record.text === '虚构'.repeat(600))).toBe(true);
});

test('真实执行器解析成员引用、复用相同只读查询并登记工具证据', async () => {
  const { tool, intents } = setup();
  const registry = new AgentToolRegistry(); registry.register(tool);
  const run = runContext(); run.allowedTools.add('health_context.search/v1');
  const executor = new ToolExecutor(registry, undefined, { async toolStarted() { return 'tool-source'; }, async toolFinished() {} });
  const request = { reasonCode: 'missing_context', requestKey: 'query-1', tool: 'health_context.search', toolVersion: 1, arguments: { relatedMemberRefs: ['child'], query: '体重' } };
  const first = await executor.executeBatch(run, [request]);
  const second = await executor.executeBatch(run, [{ ...request, requestKey: 'query-2' }]);
  expect(first[0]?.status).toBe('succeeded');
  if (first[0]?.status !== 'succeeded' || second[0]?.status !== 'succeeded') throw new Error('query failed');
  expect(second[0].data).toEqual(first[0].data);
  expect(intents).toHaveLength(1);
  expect(intents[0]?.targetMemberIds).toEqual([IDS.child]);
  expect(first[0]?.evidenceRefs).toHaveLength(2);
});

test('查询失败由执行器返回失败状态，不伪装为零记录', async () => {
  const { tool } = setup();
  const broken = createHealthContextTool({ retrieval: { async retrieve() { throw new Error('database unavailable'); } } as unknown as RetrievalService, listMembers: async () => [{ id: IDS.child, label: '虚构儿童' }] });
  expect(broken.inputSchema).toEqual(tool.inputSchema);
  const registry = new AgentToolRegistry(); registry.register(broken);
  const run = runContext(); run.allowedTools.add('health_context.search/v1');
  const result = await new ToolExecutor(registry).executeBatch(run, [{ reasonCode: 'missing_context', requestKey: 'failed-query', tool: 'health_context.search', toolVersion: 1, arguments: { relatedMemberRefs: ['child'], query: '' } }]);
  expect(result[0]).toMatchObject({ status: 'failed', error: { code: 'TOOL_FAILED' } });
  expect(result[0]).not.toHaveProperty('data');
});

test('查询结果提供可更正的受控引用，复用查询后仍能解析目标与来源',async()=>{
 const {tool}=setup();const registry=new AgentToolRegistry();registry.register(tool);
 const run=runContext();run.allowedTools.add('health_context.search/v1');
 const executor=new ToolExecutor(registry);
 const request={reasonCode:'correction_lookup',requestKey:'correct-query',tool:'health_context.search',toolVersion:1,arguments:{relatedMemberRefs:['child'],query:'体重'}};
 const [first]=await executor.executeBatch(run,[request]);
 expect(first?.status).toBe('succeeded');
 if(first?.status!=='succeeded')throw new Error('query failed');
 const item=(first.data as {records:{targetRef:string;evidenceRefs:string[];currentVersion:number}[]}).records[0]!;
 expect(item.targetRef).toMatch(/^tool-health-object-/);
 expect(item.currentVersion).toBe(1);
 expect(item.evidenceRefs).toHaveLength(1);
 expect(run.targetRefs.get(item.targetRef)).toBe('event-1');
 expect(run.evidenceRefs.get(item.evidenceRefs[0]!)).toBe(IDS.source);
 expect(run.progress.objectBindings?.[item.targetRef]).toBe('event-1');
 expect(run.progress.toolEvidenceBindings?.[item.evidenceRefs[0]!]).toBe(IDS.source);
 const {resolveReferences}=await import('../src/agent/references');
 expect(resolveReferences({target:{targetRef:item.targetRef,expectedVersion:item.currentVersion},sourceRefs:item.evidenceRefs},run)).toEqual({target:{targetRef:'event-1',expectedVersion:1},sourceRefs:[IDS.source]});
 const [second]=await executor.executeBatch(run,[{...request,requestKey:'repeat-correction-lookup'}]);
 expect(second?.status).toBe('succeeded');
 expect(JSON.stringify(first)).not.toContain(IDS.source);
 expect(JSON.stringify(first)).not.toContain('event-1');
 expect(JSON.stringify(first)).not.toContain('referenceBindings');
});

test('裁剪掉的记录不能遗留可操作引用，外家庭记录也不绑定',async()=>{
 const details=Array.from({length:20},(_,index)=>({candidate:candidate({id:`event-${index}`}),text:'虚构'.repeat(600),evidenceSourceIds:[IDS.source]}));
 details.push({candidate:candidate({id:'foreign-record',householdId:'foreign'}),text:'foreign',evidenceSourceIds:[IDS.source]});
 const {tool}=setup(details);const registry=new AgentToolRegistry();registry.register(tool);
 const run=runContext();run.allowedTools.add('health_context.search/v1');
 const [result]=await new ToolExecutor(registry).executeBatch(run,[{reasonCode:'missing_context',requestKey:'bounded',tool:'health_context.search',toolVersion:1,arguments:{relatedMemberRefs:['child'],query:''}}]);
 if(result?.status!=='succeeded')throw new Error('query failed');
 const records=(result.data as {records:unknown[]}).records;
 expect(Object.keys(run.progress.objectBindings??{})).toHaveLength(records.length);
 expect(Object.values(run.progress.objectBindings??{})).not.toContain('foreign-record');
});

test('查询取得的目标进入真实更正服务，重复执行不产生额外版本',async()=>{
 const {ActionExecutor}=await import('../src/actions/executor');
 const {fixture,NOW,newId}=await import('./support/fake-unit-of-work');
 const {proposal}=await import('./support/agent');
 const db=fixture(),run=runContext();run.allowedActions.add('health_event.correct');run.allowedTools.add('health_context.search/v1');
 const actions=new ActionExecutor({services:()=>({unitOfWork:db.run,now:()=>NOW,newId})});
 await actions.executeBatch(run,[proposal()]);
 const event=db.rows('health_events')[0]!;
 const {tool}=setup([{candidate:candidate({id:event.id,category:'daily_health'}),text:'虚构食欲记录',evidenceSourceIds:[IDS.source],structuredData:{text:'今天食欲正常'}}]);
 const registry=new AgentToolRegistry();registry.register(tool);
 const [result]=await new ToolExecutor(registry).executeBatch(run,[{reasonCode:'correction_lookup',requestKey:'lookup-correction',tool:'health_context.search',toolVersion:1,arguments:{relatedMemberRefs:['child'],query:'食欲'}}]);
 if(result?.status!=='succeeded')throw new Error('query failed');
 const item=(result.data as {records:{targetRef:string;evidenceRefs:string[];currentVersion:number}[]}).records[0]!;
 const correction={proposalKey:'correct-intake',action:'health_event.correct' as const,actionVersion:1 as const,sourceRefs:['source',...item.evidenceRefs],payload:{target:{targetRef:item.targetRef,expectedVersion:item.currentVersion},correctionReason:'用户明确更正',replace:{details:{text:'今天食欲较差'}}}};
 expect((await actions.executeBatch(run,[correction]))[0]?.status).toBe('succeeded');
 expect((await actions.executeBatch(run,[correction]))[0]?.status).toBe('succeeded');
 expect(db.rows('health_events')[0]!.eventDataJson).toEqual({text:'今天食欲较差'});
 expect(db.rows('health_event_revisions')).toHaveLength(2);
 expect(db.rows('health_events')).toHaveLength(1);
});
