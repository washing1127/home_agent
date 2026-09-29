import { describe, expect, test } from 'vitest';
import { ContextBudgetStrategy, DefaultRetrievalStrategy, RetrievalPlanner, RetrievalService, type RetrievalCandidate, type RetrievalRepository } from '../src/retrieval/index';
import { ContextAssembler } from '../src/agent/context-assembler';
import { AgentToolRegistry } from '../src/tools/registry';
import { FakeAgentStore } from './support/agent-store';
import { runContext } from './support/agent';
import { IDS } from './support/fake-unit-of-work';

const candidate = (overrides: Partial<RetrievalCandidate> = {}): RetrievalCandidate => ({
  id: '10000000-0000-7000-8000-000000000010', householdId: IDS.household, kind: 'health_event', memberIds: [IDS.child], recordedByMemberId: IDS.actor,
  occurredAt: '2026-09-17T08:00:00.000Z', category: 'measurement', eventState: 'occurred', confirmationStatus: 'effective',
  householdEvent: false, normalizedText: '体温 38.5 度', priority: 80, ...overrides,
  currentVersion: 1,
});

test('中文当前问题规划可信目标成员、时间、类别和主题词，不用全家整句盲查', () => {
  const plan = new RetrievalPlanner().plan({ householdId: IDS.household, actorMemberId: IDS.actor, queryText: '孩子上周体温怎么样？', members: [{ id: IDS.actor, label: '自己' }, { id: IDS.child, label: '孩子' }], now: new Date('2026-09-18T12:00:00+08:00') });
  expect(plan.targetMemberIds).toEqual([IDS.child]); expect(plan.categories).toEqual(['measurement']); expect(plan.queryText).toBe('体温'); expect(plan.from).toBeDefined(); expect(plan.to).toBeDefined();
});
test.each([['血压','血压'],['体重','体重'],['腹泻','腹泻']])('规划器保留实际指标/症状 %s',(_label,term)=>{const plan=new RetrievalPlanner().plan({householdId:IDS.household,actorMemberId:IDS.actor,queryText:`我最近${term}怎么样`,members:[{id:IDS.actor,label:'自己'}],now:new Date('2026-09-18T12:00:00+08:00')});expect(plan.queryText).toBe(term);});
test('症状关联问题同时检索近期症状、睡眠、饮食和日常健康，但只对症状类别强制关键词',()=>{const plan=new RetrievalPlanner().plan({householdId:IDS.household,actorMemberId:IDS.actor,queryText:'我最近头疼，和睡眠有关系吗？',members:[{id:IDS.actor,label:'自己'}],now:new Date('2026-09-18T12:00:00+08:00')});expect(plan.categories).toEqual(['symptom','sleep','diet','daily_health']);expect(plan.keywordCategories).toEqual(['symptom']);expect(plan.from).toBeDefined();expect(plan.to).toBeDefined();});
test('体检建议同时检索医疗、测量、症状和结构化体检指标历史',()=>{const plan=new RetrievalPlanner().plan({householdId:IDS.household,actorMemberId:IDS.actor,queryText:'根据历史推荐这次体检项目',members:[{id:IDS.actor,label:'自己'}],now:new Date('2026-09-18T12:00:00+08:00')});expect(plan.categories).toEqual(['medical','measurement','symptom','examination']);});
test('一句多类别综合问题同时规划睡眠、测量和饮食且不以单个主题词排除其他类别',()=>{const plan=new RetrievalPlanner().plan({householdId:IDS.household,actorMemberId:IDS.actor,queryText:'请结合今天的睡眠、体重和早餐给综合建议',members:[{id:IDS.actor,label:'自己'}],now:new Date('2026-09-18T12:00:00+08:00')});expect(plan.categories).toEqual(['measurement','sleep','diet']);expect(plan.queryText).toBe('');});

describe('RetrievalStrategy', () => {
  test('成员、时间、类别、共同事件和正式/待确认分区由元数据先过滤，记录者不等于主体', () => {
    const strategy = new DefaultRetrievalStrategy();
    const intent = { householdId: IDS.household, targetMemberIds: [IDS.child], from: '2026-09-16T00:00:00.000Z', to: '2026-09-18T00:00:00.000Z', categories: ['measurement'], includeHouseholdEvents: false, queryText: '体温', partitions: ['effective'] as const };
    const values = [candidate(), candidate({ id: '10000000-0000-7000-8000-000000000011', memberIds: [IDS.actor] }), candidate({ id: '10000000-0000-7000-8000-000000000012', confirmationStatus: 'pending_confirmation' }), candidate({ id: '10000000-0000-7000-8000-000000000013', householdEvent: true }), candidate({ id: '10000000-0000-7000-8000-000000000014', status: 'withdrawn' })];
    expect(strategy.rank(intent, values).map(x => x.id)).toEqual([values[0]!.id]);
  });
  test('序列化协议开销计入预算并显式报告截断原因和覆盖范围', () => {
    const result = new ContextBudgetStrategy({ maxCandidates: 1, maxDetails: 1, maxBytes: 2000, maxTokens: 1000 }).allocate([{ candidate: candidate(), text: '体温', evidenceSourceIds: ['source'] }], { candidateCount: 3 });
    expect(result.truncated).toBe(true); expect(result.truncationReasons).toContain('candidate_limit'); expect(result.coverage).toMatchObject({ candidateCount: 3, includedCount: 1 }); expect(result.usedBytes).toBeGreaterThan(new TextEncoder().encode('体温').byteLength);
  });
});

test('详情阶段恢复初筛优先级并重新拒绝状态竞态', async () => {
  const high=candidate({id:'10000000-0000-7000-8000-000000000031',priority:100}),low=candidate({id:'10000000-0000-7000-8000-000000000032',priority:1});
  const repository:RetrievalRepository={async search(){return{items:[high,low],hasMore:false};},async expand(_h,ids){return{items:ids.map(id=>({candidate:{...(id===high.id?high:low),priority:0,...(id===low.id?{confirmationStatus:'pending_confirmation' as const}:{})},text:id===high.id?'高':'低',evidenceSourceIds:[`source-${id}`]})),hasMore:false};}};
  const result=await new RetrievalService(repository,new DefaultRetrievalStrategy(),new ContextBudgetStrategy({maxCandidates:2,maxDetails:1,maxBytes:2000,maxTokens:1000})).retrieve({householdId:IDS.household,targetMemberIds:[IDS.child],queryText:'',partitions:['effective']});
  expect(result.items.map(x=>x.candidate.id)).toEqual([high.id]);
});
test('候选或详情页有未展开结果时 coverage 明确标记截断',async()=>{const item=candidate();const repository:RetrievalRepository={async search(){return{items:[item],hasMore:true};},async expand(){return{items:[{candidate:item,text:'体温',evidenceSourceIds:['source']}],hasMore:true};}};const result=await new RetrievalService(repository,new DefaultRetrievalStrategy(),new ContextBudgetStrategy({maxCandidates:1,maxDetails:1,maxBytes:2000,maxTokens:1000})).retrieve({householdId:IDS.household,targetMemberIds:[IDS.child],queryText:'体温',partitions:['effective']});expect(result.truncated).toBe(true);expect(result.truncationReasons).toEqual(expect.arrayContaining(['candidate_limit','detail_limit']));expect(result.coverage).toMatchObject({candidateCount:2,expandedCount:1,includedCount:1});});
test('来源超过持久化边界时确定性裁剪并报告coverage',()=>{const sources=Array.from({length:129},(_,index)=>`10000000-0000-7000-8000-${String(index).padStart(12,'0')}`);const result=new ContextBudgetStrategy({maxCandidates:2,maxDetails:2,maxBytes:65_536,maxTokens:16_000}).allocate([{candidate:candidate(),text:'体温',evidenceSourceIds:sources,sourceEvidence:sources.map(sourceId=>({sourceId,excerpt:'证据'}))}]);expect(result.items[0]?.evidenceSourceIds).toHaveLength(128);expect(result.items[0]?.sourceEvidence).toHaveLength(128);expect(result.truncated).toBe(true);expect(result.truncationReasons).toContain('content_limit');});

test.each([
  ['details', { text: 'x'.repeat(4001), values: Array.from({ length: 65 }, (_, index) => index) }],
  ['memberDetails', [{ memberId: IDS.child, values: Array.from({ length: 65 }, (_, index) => index) }]],
  ['sourceEvidence', [{ sourceId: IDS.source, location: { text: 'x'.repeat(4001), values: Array.from({ length: 65 }, (_, index) => index) } }]],
] as const)('%s 在预算前按持久化递归边界投影并报告内容裁剪', (field, value) => {
  const detail = { candidate: candidate(), text: '体温', evidenceSourceIds: [IDS.source], ...(field === 'details' ? { structuredData: value } : { [field]: value }) };
  const result = new ContextBudgetStrategy({ maxCandidates: 2, maxDetails: 2, maxBytes: 65_536, maxTokens: 16_000 }).allocate([detail]);
  expect(result.items).toHaveLength(1);
  expect(result.truncationReasons).toContain('content_limit');
  expect(JSON.stringify(result.items[0])).not.toContain('x'.repeat(4001));
});

test('全局来源额度耗尽时不包含零证据事实，且来源详情按sourceId关联', () => {
  const sources = Array.from({ length: 128 }, (_, index) => `10000000-0000-7000-8000-${String(index).padStart(12, '0')}`);
  const second = '20000000-0000-7000-8000-000000000099';
  const result = new ContextBudgetStrategy({ maxCandidates: 2, maxDetails: 2, maxBytes: 1_000_000, maxTokens: 1_000_000 }).allocate([
    { candidate: candidate({ priority: 100 }), text: '高优先级', evidenceSourceIds: sources, sourceEvidence: [...sources].reverse().map(sourceId => ({ sourceId, excerpt: sourceId })) },
    { candidate: candidate({ id: '20000000-0000-7000-8000-000000000010', priority: 90 }), text: '次优先级', evidenceSourceIds: [second], sourceEvidence: [{ sourceId: second, excerpt: '第二项' }] },
  ]);
  expect(result.items).toHaveLength(2);
  expect(result.items.every(item => item.evidenceSourceIds.length > 0)).toBe(true);
  expect(result.items[0]?.evidenceSourceIds).toHaveLength(127);
  expect(result.items[0]?.sourceEvidence?.map(value => (value as { sourceId: string }).sourceId)).toEqual(result.items[0]?.evidenceSourceIds);
  expect(result.coverage.includedCount).toBe(2);
});

test('Repository详情裁剪原因传播为coverage内容限制', async () => {
  const item = candidate();
  const repository: RetrievalRepository = { async search() { return { items: [item], hasMore: false }; }, async expand() { return { items: [{ candidate: item, text: '体温', evidenceSourceIds: [IDS.source] }], hasMore: false, truncationReasons: ['content_limit'] }; } };
  const result = await new RetrievalService(repository, new DefaultRetrievalStrategy(), new ContextBudgetStrategy({ maxCandidates: 2, maxDetails: 2, maxBytes: 4000, maxTokens: 2000 })).retrieve({ householdId: IDS.household, targetMemberIds: [IDS.child], queryText: '体温', partitions: ['effective'] });
  expect(result.truncated).toBe(true);
  expect(result.truncationReasons).toContain('content_limit');
});

test('同一 Run 恢复复用持久检索引用，排名变化不会改绑旧 targetRef',async()=>{
  let order=[candidate({id:'10000000-0000-7000-8000-000000000041',priority:100}),candidate({id:'10000000-0000-7000-8000-000000000042',priority:1})];
  const repository:RetrievalRepository={async search(){return{items:order,hasMore:false};},async expand(_h,ids){return{items:ids.map(id=>({candidate:order.find(x=>x.id===id)!,text:id,evidenceSourceIds:[`source-${id}`]})),hasMore:false};}};
  const retrieval=new RetrievalService(repository,new DefaultRetrievalStrategy(),new ContextBudgetStrategy({maxCandidates:2,maxDetails:2,maxBytes:4000,maxTokens:2000}));const store=new FakeAgentStore();const baseInputs=store.inputs.bind(store);store.inputs=async()=>({...await baseInputs(),messages:[{id:IDS.message,sourceId:IDS.source,text:'孩子体温',role:'user' as const}]});const first=runContext();await new ContextAssembler(store,new AgentToolRegistry(),retrieval).assemble(first);expect(first.targetRefs.get('retrieval-object-1')).toBe(order[0]!.id);
  order=[candidate({id:'10000000-0000-7000-8000-000000000042',priority:200}),candidate({id:'10000000-0000-7000-8000-000000000041',priority:1})];const restored={...runContext(),progress:structuredClone(store.snapshot.progress)};await new ContextAssembler(store,new AgentToolRegistry(),retrieval).assemble(restored);expect(restored.targetRefs.get('retrieval-object-1')).toBe('10000000-0000-7000-8000-000000000041');
});

describe('ContextBudgetStrategy', () => {
  test('同时限制详情数量、字节和 token，并优先保留正式关键证据', () => {
    const budget = new ContextBudgetStrategy({ maxCandidates: 4, maxDetails: 2, maxBytes: 4000, maxTokens: 2000 });
    const result = budget.allocate([
      { candidate: candidate({ id: '10000000-0000-7000-8000-000000000021', priority: 30 }), text: '普通旧对话很长很长', evidenceSourceIds: ['source-low'] },
      { candidate: candidate({ id: '10000000-0000-7000-8000-000000000022', priority: 100 }), text: '关键证据', evidenceSourceIds: ['source-high'] },
      { candidate: candidate({ id: '10000000-0000-7000-8000-000000000023', priority: 90, confirmationStatus: 'pending_confirmation' }), text: '待确认', evidenceSourceIds: ['source-pending'] },
    ]);
    expect(result.items.map(x => x.candidate.id)).toEqual(['10000000-0000-7000-8000-000000000022', '10000000-0000-7000-8000-000000000023']);
    expect(result.truncated).toBe(true); expect(result.usedBytes).toBeLessThanOrEqual(4000); expect(result.usedTokens).toBeLessThanOrEqual(2000);
  });
});

test('两级检索先取有界候选再展开详情，并只把来源明确的结果以临时引用装入 ContextAssembler', async () => {
  const calls: string[] = [];
  const repository: RetrievalRepository = {
    async search(_intent, limit) { calls.push(`search:${limit}`); return {items:[candidate()],hasMore:false}; },
    async expand(householdId, ids, limit) { calls.push(`expand:${householdId}:${ids.length}:${limit}`); return {items:[{ candidate: candidate(), text: '孩子的虚构体温记录', evidenceSourceIds: ['10000000-0000-7000-8000-000000000099'] }],hasMore:false}; },
  };
  const retrieval = new RetrievalService(repository, new DefaultRetrievalStrategy(), new ContextBudgetStrategy({ maxCandidates: 3, maxDetails: 2, maxBytes: 4000, maxTokens: 2000 }));
  const store = new FakeAgentStore();const baseInputs=store.inputs.bind(store);store.inputs=async()=>({...await baseInputs(),messages:[{id:IDS.message,sourceId:IDS.source,text:'孩子体温',role:'user' as const}]}); const run = runContext();
  const request = await new ContextAssembler(store, new AgentToolRegistry(), retrieval).assemble(run);
  expect(calls).toEqual(['search:3', `expand:${IDS.household}:1:2`]);
  expect(request.retrievedContext).toEqual([expect.objectContaining({ kind: 'health_event', status: 'effective', text: '孩子的虚构体温记录', memberRefs:['child'],eventState:'occurred',currentVersion:1,evidenceRefs: ['retrieval-evidence-1'], targetRef: 'retrieval-object-1' })]);
  expect(run.evidenceRefs.get('retrieval-evidence-1')).toBe('10000000-0000-7000-8000-000000000099');
  expect(run.targetRefs.get('retrieval-object-1')).toBe(candidate().id);
});
