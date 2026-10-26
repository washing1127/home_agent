import type { ToolExecutionResult } from '../../../contracts/src/tools';
import type { ActionProposal, ExecutionReceipt } from '../../../contracts/src/actions';
import type { JsonValue } from '../../../contracts/src/common';
import { parseOrThrow } from '../../../contracts/src/common';
import { ActionProposalSchema } from '../../../contracts/src/actions';
import type { ModelTurnRequest } from './types';

/** Conservative wording check, not a semantic proof. Execution status always comes from the server. */
export function mentionsOperationStatus(text: string): boolean {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/[\p{White_Space}\p{Cf}\p{P}\p{S}]/gu, '');
  const actionable = normalized.replace(/(?:已有|既有|历史已有|已确认)(?:的)?[^。！？]{0,40}(?:记录|数据|历史)/gu, '');
  const operation = /(记录|记下|登记|录入|保存|存入|设置|设定|提醒|闹钟|安排|更新|修改|删除|撤回|撤销|取消|确认|批准|完成|生效|暂停|恢复)/u;
  const status = /(已|了|成功|失败|完成|生效|搞定|办好|妥当|安排好|设置好|记录好|登记好|done|saved|scheduled|updated)/u;
  if (operation.test(actionable) && status.test(actionable)) return true;
  const englishOperation = /(record|sav(?:e|ed|ing)|stor(?:e|ed|ing)|log(?:ged|ging)?|schedul|remind|alarm|set|updat|modif|delet|remov|cancel|confirm|approv|withdraw|complet|activat|paus|resum)/u;
  const englishStatus = /(ihave|ive|wehave|weve|hasbeen|havebeen|isnow|already|success|fail|done|allset|completed|recorded|saved|stored|logged|scheduled|updated|modified|deleted|removed|cancelled|confirmed|approved|activated|paused|resumed)/u;
  return englishOperation.test(normalized) && englishStatus.test(normalized);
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
  sleep: '睡眠', measurement: '身体测量', diet: '饮食', exercise: '运动', symptom: '症状', daily_health: '日常健康', medical: '医疗', plan: '计划',
  weight: '体重', height: '身高', temperature: '体温', blood_pressure: '血压', systolic: '收缩压', diastolic: '舒张压',
  value: '数值', unit: '单位', amount: '份量', food: '食物', foods: '食物', meal: '餐次', duration: '时长', hours: '小时',
  kg: '公斤', g: '克', cm: '厘米', text: '内容', description: '描述', name: '名称', type: '类型', metric: '指标',
};
function cleanSummary(value: string): string {
  return value.replace(/\b(?:receipt|object|confirmation|member|evidence)-[a-z0-9-]+\b/giu, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/giu, '').replace(/[\r\n]+/g, ' ').trim();
}
function detailsSummary(value: JsonValue, depth = 0): string {
  if (depth > 8 || value === null) return '';
  if (typeof value === 'string') return cleanSummary(labels[value] ?? value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value)) return value.map(item => detailsSummary(item, depth + 1)).filter(Boolean).join('、');
  return Object.entries(value).filter(([key]) => !/(?:Ref|Refs|Id|Ids|schemaVersion|status)$/u.test(key)).map(([key, item]) => {
    const content = detailsSummary(item, depth + 1);
    return content ? `${labels[key] ? `${labels[key]}：` : ''}${content}` : '';
  }).filter(Boolean).join('，');
}
function actionSummary(proposal: ActionProposal | undefined, members: readonly { memberRef: string; label: string }[], confirmations: ModelTurnRequest['pendingConfirmations']): string {
  if (!proposal) return '本轮操作';
  const subject = (refs: readonly string[]) => refs.map(ref => members.find(member => member.memberRef === ref)?.label).filter((label): label is string => !!label).map(cleanSummary).join('、');
  const p = proposal;
  switch (p.action) {
    case 'health_event.record': return [subject(p.payload.relatedMemberRefs), p.payload.occurredAt.originalExpression, p.payload.eventState === 'planned' ? '计划' : '', labels[p.payload.eventKind], detailsSummary(p.payload.details)].filter(Boolean).join('；');
    case 'health_event.composite_record': return [subject(p.payload.commonEvent.relatedMemberRefs), labels[p.payload.commonEvent.eventKind] ?? '共同健康事件', p.payload.commonEvent.occurredAt.originalExpression, detailsSummary(p.payload.commonEvent.details), ...p.payload.memberDetails.map(item => `${subject([item.memberRef])}：${detailsSummary(item.details)}`)].filter(Boolean).join('；');
    case 'health_event.correct': {
      const change = p.payload.replace;
      const states: Record<string, string> = { planned: '计划中', ongoing: '进行中', occurred: '已发生', cancelled: '已取消' };
      return ['健康事件更正', change.relatedMemberRefs ? `主体：${subject(change.relatedMemberRefs)}` : '', change.occurredAt ? `时间：${[change.occurredAt.originalExpression, change.occurredAt.start, change.occurredAt.end].filter(Boolean).join('，')}` : '', change.eventState ? `状态：${states[change.eventState] ?? '已更新'}` : '', detailsSummary(change.details ?? null)].filter(Boolean).join('；');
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
        return `${label}；${actionSummary(original, members, [])}`;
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
    const raw = actionSummary(proposal, members, confirmations);
    const summary = raw.length > maxSummaryLength ? `${raw.slice(0, maxSummaryLength)}（摘要，完整内容见记录）` : raw;
    if (receipt.status === 'succeeded') {
      const recorded = proposal?.action === 'health_event.record' || proposal?.action === 'health_event.composite_record' || proposal?.action === 'memory.propose' || proposal?.action === 'family_knowledge.propose';
      return `${recorded ? '已记录' : '已完成'}：${summary}。`;
    }
    if (receipt.status === 'needs_confirmation') return `等待确认，尚未生效：${summary}。请在确认卡片中确认、修改或不记录。`;
    if (receipt.status === 'unknown') return `结果未知，正在核对：${summary}。请勿重复提交。`;
    if (receipt.status === 'not_executed_superseded') return `未执行：${summary}。新消息已取代这项操作。`;
    return `未完成：${summary}。请检查输入或稍后重试。`;
  }).join('\n');
}
