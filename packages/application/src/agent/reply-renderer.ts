import type { ToolExecutionResult } from '../../../contracts/src/tools';
import type { ExecutionReceipt } from '../../../contracts/src/actions';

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
  const allCommitted = receipts.length > 0 && receipts.every(receipt => receipt.status === 'succeeded' || receipt.status === 'needs_confirmation');
  return (claimsReminder && !hasReminderReceipt) || (claimsFailure && allCommitted);
}

export function renderReply(text: string, receiptText: string | undefined, tools: readonly ToolExecutionResult[], receipts: readonly ExecutionReceipt[] = []): string {
  const status = receiptText ?? '本轮没有执行记录、修改或提醒操作。';
  if (receiptText && !contradictsReceipts(text, receipts)) return text;
  if (!mentionsOperationStatus(text)) return `${text}\n\n执行状态：\n${status}`;
  const results = !receiptText ? tools.filter(result => result.status === 'succeeded').map(result => JSON.stringify('data' in result ? result.data : null)).join('\n').slice(0, 12_000) : '';
  return status + (results ? `\n查询数据：\n${results}` : '');
}
