import type { ModelTurnOutput } from '../../../contracts/src/model-turn';
import type { ModelTurnRequest } from './types';

// Only ask for a second decision. This does not authorize, create or repair actions.
export function recordingReview(request: ModelTurnRequest, output: ModelTurnOutput): ModelTurnRequest['recordingReview'] {
  if (request.recordingReview || request.familyUpdates || output.kind === 'tool_requests') return;
  const text = request.messages.find(m => m.evidenceRef === request.currentMessageRef && m.role === 'user')?.text.trim();
  if (!text || /假设|如果|比如|打算|计划|准备吃|不要记|不用记|不记录|别记|取消/u.test(text)) return;
  const proposals = output.kind === 'action_proposals' ? output.proposals : [];
  if (proposals.some(item => item.action !== 'health_event.record')) return;

  if (/(?:划船|下拉|推肩|肩推|卧推|硬拉|深蹲|弯举|平举)/u.test(text) &&
      [...text.matchAll(/\d+(?:\.\d+)?\s*[*×x]\s*\d+/giu)].length >= 2 &&
      !proposals.some(item => item.action === 'health_event.record' && item.payload.eventKind === 'exercise')) return 'exercise';
  if (/[?？]|吗|怎么样/u.test(text)) return;

  const dates = new Set<string>();
  let meal = false;
  for (const item of proposals) {
    if (item.action !== 'health_event.record') continue;
    if (item.payload.eventKind === 'measurement') {
      dates.add(item.payload.occurredAt.localDate ?? item.payload.occurredAt.originalExpression);
    }
    if (item.payload.eventKind === 'diet') meal = true;
  }
  if (/(?:称重|体重)[：: ]*\d/u.test(text)) {
    const mentions = text.matchAll(/(今天|昨天|前天|周[一二三四五六日天])(?:早上|上午|早晨)?(?:称重|体重)?[：: ]*\d+(?:\.\d+)?/gu);
    const days = new Set([...mentions].map(match => match[1]));
    if (dates.size < Math.max(1, days.size)) return 'measurements';
  }
  if (!meal && request.dietSkill && text.length <= 100 &&
      /再加|加餐|吃了|(?:\d+(?:\.\d+)?\s*(?:g\b|ml\b|克|毫升|块|碗|份))|(?:截止|截至).{0,16}一样/iu.test(text)) return 'meal';
}
