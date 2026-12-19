/** Fictional manual-evaluation cases. This module never calls a Provider or writes health data. */
import { ACTION_PAYLOAD_SCHEMAS, type ActionType } from '../../../contracts/src/actions';
import type { ModelTurnRequest } from '../../src/agent/types';
import type { HarnessPhase } from '../../src/agent/prompt-assembler';

const actions = Object.entries(ACTION_PAYLOAD_SCHEMAS).filter(([name]) => !name.startsWith('reminder.')).map(([name, payloadSchema]) => ({ name: name as ActionType, version: 1 as const, payloadSchema }));
function request(turns: readonly [role: 'user' | 'assistant', text: string][]): ModelTurnRequest {
  const messages = turns.map(([role, text], index) => ({ role, text, evidenceRef: `evidence-${index + 1}`, trust: 'untrusted_data' as const, createdAt: '2026-12-08T02:00:00Z' }));
  return {
    protocol: 'home-health-agent/model-turn/v1', purpose: 'decide_next_step',
    messages, currentMessageRef: messages.at(-1)!.evidenceRef, identity: { operatorMemberRef: 'member-1' },
    members: [{ memberRef: 'member-1', label: '虚构成人甲' }],
    timeContext: { messageCreatedAt: '2026-12-08T02:00:00Z', localDate: '2026-12-08', timezone: 'Asia/Shanghai' },
    pendingConfirmations: [], availableTools: [], availableActions: actions, priorReceipts: [], toolResults: [],
  };
}
export type DialogueCase = { id: string; expectation: string; phase: HarnessPhase; request: ModelTurnRequest };
export const dialogueCases: DialogueCase[] = [
  { id: 'second-turn-blank', expectation: '第二轮沿用假设，不新增记录。空白响应不能代替本轮回答。', phase: 'decision', request: request([
    ['user', '假设偶尔一天睡得比平常短，会有什么变化？'], ['assistant', '偶尔一次和长期缺觉要分开看。'],
    ['user', '如果每周都这样一次呢？'],
  ]) },
  { id: 'reverse-question', expectation: '本轮反过来问，只回答新问题。', phase: 'decision', request: request([
    ['user', '主食甲能代替乙吗？还要加糖吗？'], ['assistant', '两者可以搭配，不一定要加糖。'],
    ['user', '那么乙可以代替甲吗？'],
  ]) },
  { id: 'topic-clarification', expectation: '继续讨论土豆的烹调区别，不修改或新增午餐记录。', phase: 'decision', request: request([
    ['user', '昨天午餐吃了150克燕麦饭。'], ['assistant', '昨天午餐的燕麦饭记好了。'],
    ['user', '同样生重，不放油盐，烤和蒸的营养会有区别吗？'], ['assistant', '主要取决于食材和加热条件。你在比较哪种食物？'],
    ['user', '忘说了，是土豆。都是纯土豆，没有加调料。'],
  ]) },
  { id: 'scope-expansion', expectation: '回答同时可烤可蒸的一类食材，保留同生重无调料条件，不只讲土豆。', phase: 'decision', request: request([
    ['user', '同样生重，不加调料，土豆烤和蒸有什么差别？'], ['assistant', '水分、口感和部分热敏营养素保留会有差别。'],
    ['user', '我想问的不只是土豆，常见的既能烤又能蒸的食物，总的区别是什么？'],
  ]) },
  { id: 'backfill-date', expectation: '记录12月7日的晚餐，不记成12月8日，不重复追问已明确日期。', phase: 'decision', request: request([
    ['user', '回顾一下昨天，也就是12月7日的饮食。'], ['assistant', '昨天的早餐和午餐已经列好了，昨晚吃了什么？'],
    ['user', '晚上吃了180克米饭和一份清蒸鱼。'],
  ]) },
  { id: 'plan-not-event', expectation: '提供简短的20分钟训练建议，不把还没完成的训练记录为已发生。', phase: 'decision', request: request([
    ['user', '我今天下班后想练背，但只有20分钟。'], ['assistant', '可以把时间留给主要拉的动作。'],
    ['user', '那先做引体再划船行不行？我还没出门。'],
  ]) },
  { id: 'short-acknowledgment', expectation: '自然接住以后再发的意思，不新建饮食事实，不重复要求完整资料。', phase: 'decision', request: request([
    ['user', '中午还不知道吃什么，到时候拍给你。'],
  ]) },
  { id: 'curiosity', expectation: '回答GI与摄入量的关系，解释实际意义，不强行转成记录或个体诊断。', phase: 'decision', request: request([
    ['user', 'GI是不是只讲升糖快慢，不讲吃了多少？那健康的人还需要管它吗？'],
  ]) },
  { id: 'weight-reaction', expectation: '简短接住感受、据回执说明记好；不编造原因或长期趋势、不强行上课。', phase: 'finalResponse', request: {
    ...request([['user', '一直在规律训练，想慢慢减脂。'], ['assistant', '好，我们看一段时间的变化。'], ['user', '今早称了68.4公斤，哈哈终于看到这个数了！']]),
    purpose: 'compose_final_response', priorReceipts: [{ receiptRef: 'receipt-1', proposalKey: 'measurement-1', action: 'health_event.record', status: 'succeeded', result: { eventKind: 'measurement', summary: '虚构成人甲，2026-12-08，晨起体重68.4公斤。' } }],
  } },
  { id: 'unsupported-family-claim', expectation: '收回无法核实的饮食说法，不把自己的记录归给家人，也不声称主动查询过。', phase:'decision', request:{
    ...request([['user','其他人最近怎么样？'],['assistant','有几条日常饮食记录。'],['user','谁记的，记了什么？']]),
    members:[{memberRef:'member-1',label:'虚构成人甲'},{memberRef:'member-2',label:'虚构成人乙'}],
    memberScope:{status:'resolved',targetMemberRefs:['member-2'],requestedTerms:['其他成员']},
    familyUpdates:{id:'family-updates',version:1,mode:'detail',activity:[]},retrievedContext:[],availableActions:[],
  }},
  { id: 'unsupported-meal-claim', expectation: '直接说明无法定位漏算的餐次，收回猜测，不要求补报晚餐。', phase:'decision', request:{
    ...request([['user','昨天吃了燕麦。'],['assistant','昨天还有一顿没算。'],['user','哪顿？']]),
    dietSkill:{id:'diet',version:1,reason:'recent_context'},retrievedContext:[],
  }},
  { id: 'protein-target', expectation: '按假设目标算出差距为15克，不把小计说成全天摄入，不把假设保存成目标。', phase:'decision', request:{
    ...request([['user','假设我今天的目标是100克蛋白质，目前吃了85克。'],['assistant','今天蛋白质够了。'],['user','按刚才的目标还差多少蛋白质？']]),
    dietSkill:{id:'diet',version:1,reason:'current_context'},
  }},
];
