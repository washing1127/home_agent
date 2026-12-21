import type {ChatMessage} from '../chat/types';

export const PAGE_SIZE = 20;
export interface MessageWindow {
  messages: readonly ChatMessage[];
  cursor: string | undefined;
}
export interface ContextWindow {
  messages: readonly ChatMessage[];
  hasOlder: boolean;
  hasNewer: boolean;
}
export interface HistoryFilter { favoritesOnly?: true; query?: string; from?: string; until?: string }
export interface HistoryAccess {
  context: (id:string, direction:'around'|'older'|'newer', signal:AbortSignal) => Promise<ContextWindow>;
  cursor: string | undefined;
  older: (cursor:string, signal:AbortSignal) => Promise<void>;
  list: (filter:HistoryFilter, cursor:string|undefined, signal:AbortSignal) => Promise<MessageWindow>;
}

export function searchFilter(text:string, date:string):HistoryFilter {
  const query = text.trim();
  const filter:HistoryFilter = query ? {query} : {};
  if (!date) return filter;
  const start = new Date(date+'T00:00:00');
  const [year,month,day] = date.split('-').map(Number);
  if (!year || year > 9999 || start.getFullYear()!==year || start.getMonth()+1!==month || start.getDate()!==day)
    throw new RangeError('日期无效');
  const next = new Date(start);
  next.setDate(next.getDate()+1);
  return {...filter,from:start.toISOString(),until:next.toISOString()};
}

// Both windows are in display order. Only stitch pages with a known boundary.
export function mergeLatest(previous: MessageWindow, latest: MessageWindow): MessageWindow {
  if (!latest.cursor || !latest.messages.length) return latest;
  const start=previous.messages.findIndex(m=>m.id===latest.messages[0]?.id);
  if (start<=0) return latest;
  const ids=new Set(latest.messages.map(m=>m.id));
  return {cursor:previous.cursor, messages:[
    ...previous.messages.slice(0,start).filter(m=>!ids.has(m.id)), ...latest.messages,
  ]};
}

export function prependOlder(current: MessageWindow, cursor:string, older:MessageWindow):MessageWindow {
  if(current.cursor!==cursor) return current;
  const existing=new Set(current.messages.map(m=>m.id));
  return {cursor:older.cursor,messages:[...older.messages.filter(m=>!existing.has(m.id)),...current.messages]};
}
