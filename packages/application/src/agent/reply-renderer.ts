import { summarizeExercise } from '../health-insights/exercise-summary';
import type { ToolExecutionResult } from '../../../contracts/src/tools';
import type { ActionProposal, ExecutionReceipt } from '../../../contracts/src/actions';
import type { JsonValue } from '../../../contracts/src/common';
import { parseOrThrow } from '../../../contracts/src/common';
import { ActionProposalSchema } from '../../../contracts/src/actions';
import type { ModelTurnRequest } from './types';

/** Conservative wording check, not a semantic proof. Execution status always comes from the server. */
export function mentionsOperationStatus(text: string, contextText = text): boolean {
  // Completion must qualify the operation itself. Combining unrelated words across
  // an answer (e.g. “吃了…根据记录…”) destroys valid explanations and follow-ups.
  const operation = '(?:记录|记下|记住|登记|录入|保存|存入|设置|设定|安排|更新|修改|删除|撤回|撤销|取消|确认|批准|暂停|恢复)';
  const qualifier = '(?:(?:为|帮|替)(?:你|您|大家)|成功|妥善|自动|全部|重新|完成了?)*';
  const completed = new RegExp(`(?:已(?:经)?${qualifier}${operation}|${operation}(?:了|好了?|成功|失败|完成|完毕)|(?:提醒|闹钟)已(?:经)?生效)`, 'u');
  return text.normalize('NFKC').toLowerCase().split(/[。！？!?；;，,\n]/u).some(clause => {
    // In a retrospective list, “午餐：已记录…” describes an existing item.
    // Explicit actor/current-turn labels remain subject to the normal check.
    if (/(?:回顾|历史|以往|此前|之前)/u.test(contextText) && /^\s*[-*\d.)、\s]*[^：:]{1,80}[：:]/u.test(clause)
      && !/(?:我|我们|本轮|现在|此次|操作结果)/u.test(clause.split(/[：:]/u)[0]!)) return false;
    const chinese = clause.replace(/[\p{White_Space}\p{Cf}\p{P}\p{S}]/gu, '')
      // Attributive completed operations refer to existing records, not this turn.
      .replace(new RegExp(`已(?:经)?${operation}(?:了)?的`, 'gu'), '')
      .replace(new RegExp(`(?:之前|此前|先前|上次|早先|刚才)(?:已(?:经)?|曾(?:经)?)?${qualifier}${operation}(?:了)?`, 'gu'), '')
      .replace(new RegExp(`^(?:你|您)已(?:经)?${qualifier}${operation}(?:了)?`, 'u'), '')
      .replace(new RegExp(`(?:没有|尚未|并未|未曾|还未|未)${qualifier}${operation}(?:了|成功|完成|好)?`, 'gu'), '');
    if (completed.test(chinese)) return true;
    const english = clause.replace(/[\p{Cf}]/gu, '');
    return /\b(?:i(?: have|'ve)?|we(?: have|'ve)?|has been|have been|is now)\s+(?:already\s+|successfully\s+)?(?:recorded|saved|stored|logged|scheduled|updated|modified|deleted|removed|cancelled|confirmed|approved|withdrawn|activated|paused|resumed)\b/u.test(english)
      || /\b(?:record|reminder|alarm)\s+(?:is\s+)?(?:all set|saved|scheduled|updated|confirmed)\b/u.test(english);
  });
}

/** Remove only unsupported write statements; an answer is not an atomic status message. */
export function renderReadOnlyReply(text: string): string {
  const claimsWrite = (sentence: string) => mentionsOperationStatus(sentence, text)
    && /记录|记下|记住|登记|录入|保存|存入|修改|删除|撤回|撤销|确认|批准|提醒|闹钟|\b(?:saved|recorded|stored|modified|deleted|confirmed|reminder)\b/iu.test(sentence);
  const sentences = text.split(/(?<=[。！？!?])\s*|(?<=\.)\s+|\n+/u).filter(sentence => sentence.trim());
  if (!sentences.some(claimsWrite)) return text;
  const answer = sentences.filter(sentence => !claimsWrite(sentence)).join('\n').trim();
  const status = '本轮没有保存或修改健康记录。';
  return answer ? `${answer}\n\n${status}` : status;
}

function contradictsReceipts(text: string, receipts: readonly ExecutionReceipt[]): boolean {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/[\p{White_Space}\p{Cf}\p{P}\p{S}]/gu, '');
  const claimsReminder = /(提醒|闹钟|remind|alarm|schedul)/u.test(normalized);
  const hasReminderReceipt = receipts.some(receipt => receipt.action.startsWith('reminder.'));
  const claimsFailure = /(保存失败|记录失败|登记失败|未保存|未记录|未完成|failed|not(?:saved|recorded|completed))/u.test(normalized);
  const allSucceeded = receipts.length > 0 && receipts.every(receipt => receipt.status === 'succeeded');
  const deniesCurrentOperations = receipts.length > 0 && /(本轮|此次|当前)(?:没有|未)(?:执行|进行|产生|完成)(?:任何)?(?:新)?(?:操作|动作|记录|修改|写入)/u.test(normalized);
  const exposesInternalMetadata = /receipt[-_:][a-z0-9-]+/iu.test(text)
    || /\b(?:succeeded|needs_confirmation|failed_retryable|failed_terminal|not_executed_superseded)\b/iu.test(text)
    || /(模型|provider)(?:连接|调用)(?:成功|正常|完成)/iu.test(normalized);
  return (claimsReminder && !hasReminderReceipt) || (claimsFailure && allSucceeded) || deniesCurrentOperations || exposesInternalMetadata;
}

export function renderReply(text: string, receiptText: string | undefined, tools: readonly ToolExecutionResult[], receipts: readonly ExecutionReceipt[] = []): string {
  const status = receiptText ?? '本轮没有执行记录、修改或提醒操作。';
  if (receiptText && !contradictsReceipts(text, receipts)) return text;
  if (!mentionsOperationStatus(text)) return `${text}\n\n执行状态：\n${status}`;
  const results = !receiptText ? tools.filter(result => result.status === 'succeeded').map(result => JSON.stringify('data' in result ? result.data : null)).join('\n').slice(0, 12_000) : '';
  return status + (results ? `\n查询数据：\n${results}` : '');
}

const labels: Record<string, string> = {
  breakfast:'早餐',lunch:'午餐',dinner:'晚餐',snack:'加餐',
  sleep: '睡眠', measurement: '身体测量', diet: '饮食', exercise: '运动', symptom: '症状', daily_health: '日常健康', medical: '医疗', plan: '计划',
  weight: '体重', height: '身高', temperature: '体温', blood_pressure: '血压', systolic: '收缩压', diastolic: '舒张压',
  value: '数值', unit: '单位', amount: '份量', food: '食物', foods: '食物', meal: '餐次', duration: '时长', hours: '小时',
  kg: '公斤', g: '克', cm: '厘米', text: '内容', description: '描述', name: '名称', type: '类型', metric: '指标',
};
function cleanSummary(value: string): string {
  return value.replace(/\b(?:receipt|object|confirmation|member|evidence)-[a-z0-9-]+\b/giu, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/giu, '').replace(/[\r\n]+/g, ' ').trim();
}
function detailsSummary(value: JsonValue, depth = 0, weightLabel = '体重'): string {
  if (depth > 8 || value === null) return '';
  if (typeof value === 'string') return cleanSummary(labels[value] ?? value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value)) return value.map(item => detailsSummary(item, depth + 1, weightLabel)).filter(Boolean).join('、');
  return Object.entries(value).filter(([key]) => !/(?:Ref|Refs|Id|Ids|schemaVersion|status)$/u.test(key)).map(([key, item]) => {
    const content = detailsSummary(item, depth + 1, weightLabel);
    return content ? `${key === 'weight' ? `${weightLabel}：` : labels[key] ? `${labels[key]}：` : ''}${content}` : '';
  }).filter(Boolean).join('，');
}
function actionSummary(proposal: ActionProposal | undefined, members: readonly { memberRef: string; label: string }[], confirmations: ModelTurnRequest['pendingConfirmations'], eventKind?: string): string {
  if (!proposal) return '本轮操作';
  const subject = (refs: readonly string[]) => refs.map(ref => members.find(member => member.memberRef === ref)?.label).filter((label): label is string => !!label).map(cleanSummary).join('、');
  const p = proposal;
  switch (p.action) {
    case 'health_event.record': return [subject(p.payload.relatedMemberRefs), p.payload.occurredAt.originalExpression, p.payload.eventState === 'planned' ? '计划' : '', labels[p.payload.eventKind], (p.payload.eventKind === 'exercise' ? summarizeExercise(p.payload.details) : detailsSummary(p.payload.details))].filter(Boolean).join('；');
    case 'health_event.composite_record': return [subject(p.payload.commonEvent.relatedMemberRefs), labels[p.payload.commonEvent.eventKind] ?? '共同健康事件', p.payload.commonEvent.occurredAt.originalExpression, (p.payload.commonEvent.eventKind === 'exercise' ? summarizeExercise(p.payload.commonEvent.details) : detailsSummary(p.payload.commonEvent.details)), ...p.payload.memberDetails.map(item => `${subject([item.memberRef])}：${p.payload.commonEvent.eventKind === 'exercise' ? summarizeExercise(item.details) : detailsSummary(item.details)}`)].filter(Boolean).join('；');
    case 'health_event.correct': {
      const change = p.payload.replace;
      const states: Record<string, string> = { planned: '计划中', ongoing: '进行中', occurred: '已发生', cancelled: '已取消' };
      return ['健康事件更正', change.relatedMemberRefs ? `主体：${subject(change.relatedMemberRefs)}` : '', change.occurredAt ? `时间：${[change.occurredAt.originalExpression, change.occurredAt.start, change.occurredAt.end].filter(Boolean).join('，')}` : '', change.eventState ? `状态：${states[change.eventState] ?? '已更新'}` : '', eventKind === 'exercise' ? summarizeExercise(change.details ?? null) : detailsSummary(change.details ?? null, 0, eventKind === 'measurement' ? '体重' : '重量')].filter(Boolean).join('；');
    }
    case 'health_event.retract': return '健康事件撤回';
    case 'memory.propose': return `${subject(p.payload.relatedMemberRefs)}；${detailsSummary(p.payload.content)}`;
    case 'memory.correct': return `记忆更正；${detailsSummary(p.payload.content)}`;
    case 'memory.retract': return '记忆撤回';
    case 'family_knowledge.propose': return `家庭公共知识；${detailsSummary(p.payload.content)}`;
    case 'confirmation.resolve': {
      const label = p.payload.decision === 'reject' ? '拒绝候选，候选不生效' : p.payload.decision === 'modify' ? '修改并确认候选' : '确认候选';
      const candidate = confirmations.find(item => item.confirmationRef === p.payload.confirmationRef);
      if (!candidate || candidate.action === 'confirmation.resolve') return label;
      try {
        const original = parseOrThrow(ActionProposalSchema, { proposalKey: 'candidate-summary', action: candidate.action, actionVersion: 1, sourceRefs: p.sourceRefs, payload: p.payload.decision === 'modify' ? p.payload.modifiedPayload : candidate.payload });
        return `${label}；${actionSummary(original, members, [], eventKind)}`;
      } catch { return label; }
    }
    default: return '本轮操作';
  }
}

/** Arbitrary model prose is not evidence that a write happened. Display trusted outcomes for every receipt. */
export function groundFinalReply(text: string, receipts: readonly ExecutionReceipt[], proposals: readonly ActionProposal[], members: readonly { memberRef: string; label: string }[], confirmations: ModelTurnRequest['pendingConfirmations'] = []): string {
  if (!receipts.length) return text;
  const maxSummaryLength = Math.max(16, Math.min(1200, Math.floor(15_000 / receipts.length) - 64));
  return receipts.map(receipt => {
    const proposal = proposals.find(item => item.proposalKey === receipt.proposalKey && item.action === receipt.action);
    const raw = actionSummary(proposal, members, confirmations, receipt.result?.eventKind);
    const summary = raw.length > maxSummaryLength ? `${raw.slice(0, maxSummaryLength)}（摘要，完整内容见记录）` : raw;
    if (receipt.status === 'succeeded') {
      const recorded = proposal?.action === 'health_event.record' || proposal?.action === 'health_event.composite_record' || proposal?.action === 'memory.propose' || proposal?.action === 'family_knowledge.propose';
      return `${recorded ? '已记录' : '已完成'}：${summary}。`;
    }
    if (receipt.status === 'needs_confirmation') return `等待确认，尚未生效：${summary}。请核对后确认或不记录；需要修改可直接发消息说明。`;
    if (receipt.status === 'unknown') return `结果未知，正在核对：${summary}。请勿重复提交。`;
    if (receipt.status === 'not_executed_superseded') return `未执行：${summary}。新消息已取代这项操作。`;
    return `未完成：${summary}。请检查输入或稍后重试。`;
  }).join('\n');
}
