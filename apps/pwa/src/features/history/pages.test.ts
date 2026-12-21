import {expect,test} from 'vitest';
import type {ChatMessage} from '../chat/types';
import {mergeLatest, prependOlder, searchFilter} from './pages';

const item=(id:string,text=id): ChatMessage => ({id,role:'user',text,delivery:'saved'});
test('an SSE refresh keeps older pages, their cursor and the newest copy of overlapping messages',()=>{
  const first={messages:[item('b'),item('c')],cursor:'before-b'};
  const more=prependOlder(first,'before-b',{messages:[item('a'),item('b','stale')],cursor:'before-a'});
  expect(more.messages).toEqual([item('a'),item('b'),item('c')]);
  const current=mergeLatest(more,{messages:[item('c','edited'),item('d')],cursor:'before-c'});
  expect(current).toEqual({messages:[item('a'),item('b'),item('c','edited'),item('d')],cursor:'before-a'});
  expect(prependOlder(current,'before-b',first)).toBe(current);
  const end=prependOlder(current,'before-a',{messages:[item('0')],cursor:undefined});
  expect(mergeLatest(end,first).cursor).toBeUndefined();
});
test('a replaced window never joins unrelated or discontinuous conversations',()=>{
  const first={messages:[item('a')],cursor:'older'};
  const other={messages:[item('z')],cursor:'other'};
  expect(mergeLatest(first,other)).toEqual(other);
  expect(mergeLatest(first,{messages:[],cursor:undefined}).messages).toEqual([]);
});
test('a local date uses local midnight through the next midnight and trims a literal search',()=>{
  expect(searchFilter('  早餐%_ ', '2026-09-20')).toEqual({
    query:'早餐%_',from:new Date(2026,8,20).toISOString(),until:new Date(2026,8,21).toISOString(),
  });
  expect(searchFilter('  ','')).toEqual({});
  expect(()=>searchFilter('','2026-02-30')).toThrow();
});
