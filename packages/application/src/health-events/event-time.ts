import { reject } from '../../../domain/src';
import type { ActionProposal } from '../../../contracts/src/actions';
import { resolveDietScopeDate } from '../health-insights/daily-diet-context';

export type EventTime = Extract<ActionProposal, { action: 'health_event.record' }>['payload']['occurredAt'];
export type EventTimeAnchor = { messageCreatedAt: string | null; messageText?: string | null; timezone: string };

function explicitDate(expression: string): string | null {
  const match = /^(\d{4})[-年/.](\d{1,2})[-月/.](\d{1,2})(?:日|号)?(?:的)?(?:早上|上午|中午|下午|晚上|早餐|午餐|晚餐)?$/u.exec(expression.replace(/\s+/gu, ''));
  if (!match) return null;
  const date = `${match[1]}-${match[2]!.padStart(2, '0')}-${match[3]!.padStart(2, '0')}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

/** A day boundary is an index for day-precision facts, never a claimed event clock time. */
function dayBoundary(date: string, timezone: string): string | null {
  try {
    const desired = Date.parse(`${date}T00:00:00Z`);
    const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    const projected = (value: number) => {
      const parts = formatter.formatToParts(new Date(value));
      const part = (type: string) => parts.find(item => item.type === type)!.value;
      return Date.parse(`${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}Z`);
    };
    let instant = desired;
    for (let attempt = 0; attempt < 4; attempt++) {
      const local = projected(instant);
      if (local === desired) return new Date(instant).toISOString();
      instant += desired - local;
    }
    return null;
  } catch { return null; }
}

/** Resolve explicit local dates deterministically; legacy relative dates use persisted source evidence. */
export function normalizeEventTime(time: EventTime, anchor: EventTimeAnchor): EventTime {
  if (time.localDate !== undefined) {
    if (time.precision !== 'day' || !time.timezone || !/^\d{4}-\d{2}-\d{2}$/.test(time.localDate)
      || explicitDate(time.localDate) !== time.localDate) reject('INVALID_EVENT_LOCAL_DATE');
    const start = dayBoundary(time.localDate, time.timezone);
    if (!start) reject('INVALID_EVENT_LOCAL_DATE');
    // Ignore model-computed instants: this is a day index, not a claimed occurrence time.
    return { originalExpression: time.originalExpression, precision: 'day', timezone: time.timezone, start };
  }
  if (time.precision !== 'day' || time.start || time.end) return { ...time };
  const timezone = time.timezone ?? anchor.timezone;
  const date = explicitDate(time.originalExpression) ?? resolveDietScopeDate({
    occurredAt: null, originalTimeExpression: time.originalExpression, timePrecision: time.precision,
    sourceMessageCreatedAt: anchor.messageCreatedAt, sourceMessageText: anchor.messageText ?? null, timezone,
  });
  const start = date ? dayBoundary(date, timezone) : null;
  return start ? { ...time, start, timezone } : { ...time };
}
