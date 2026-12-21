// @vitest-environment jsdom
import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import {SafeError, type MessageFavorite} from '@home-health/contracts';
import {useFavorites} from './useFavorites';

afterEach(cleanup);

test('repeated taps wait for one server receipt and a delayed page does not undo it',async()=>{
  let complete!:(receipt:MessageFavorite)=>void;
  const setFavorite=vi.fn(()=>new Promise<MessageFavorite>(resolve=>{complete=resolve;}));
  const {result}=renderHook(()=>useFavorites({setFavorite},false,vi.fn()));
  const started=result.current.revision.current;
  act(()=>{
    void result.current.controls.save('a',true);
    void result.current.controls.save('a',true);
  });
  expect(setFavorite).toHaveBeenCalledOnce();
  expect(result.current.controls.selected.size).toBe(0);
  expect(result.current.controls.busy.has('a')).toBe(true);
  await act(async()=>complete({messageId:'a',favorite:true}));
  act(()=>result.current.receive([{id:'a',favorite:false},{id:'b',favorite:true}],started));
  expect(result.current.controls.selected).toEqual(new Set(['a','b']));
  act(()=>result.current.receive([{id:'a',favorite:false}],result.current.revision.current));
  expect(result.current.controls.selected).toEqual(new Set(['b']));
});

test('reset clears personal favorites and ignores late replies from the previous login',async()=>{
  let complete!:(receipt:MessageFavorite)=>void;
  const setFavorite=vi.fn<(input:MessageFavorite,signal:AbortSignal)=>Promise<MessageFavorite>>(()=>new Promise<MessageFavorite>(resolve=>{complete=resolve;}));
  const {result}=renderHook(()=>useFavorites({setFavorite},false,vi.fn()));
  act(()=>{
    result.current.receive([{id:'b',favorite:true}],0);
    void result.current.controls.save('a',true);
    result.current.reset();
  });
  expect(setFavorite.mock.calls[0]?.[1].aborted).toBe(true);
  await act(async()=>complete({messageId:'a',favorite:true}));
  expect(result.current.controls.selected.size).toBe(0);
  expect(result.current.controls.busy.size).toBe(0);
});

test('a mismatched receipt leaves the star unchanged and a revoked session expires',async()=>{
  const expire=vi.fn();
  const setFavorite=vi.fn().mockResolvedValueOnce({messageId:'b',favorite:true})
    .mockRejectedValueOnce(new SafeError({code:'AUTH_SESSION_INVALID',category:'permission',retryable:false,userMessage:'请重新登录'}));
  const {result}=renderHook(()=>useFavorites({setFavorite},false,expire));
  await act(async()=>result.current.controls.save('a',true));
  expect(result.current.controls.selected.size).toBe(0);
  expect(result.current.controls.failed.has('a')).toBe(true);
  await act(async()=>result.current.controls.save('a',true));
  expect(expire).toHaveBeenCalledOnce();
});
