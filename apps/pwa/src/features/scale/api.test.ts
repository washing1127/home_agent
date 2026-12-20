import { expect, test, vi } from 'vitest';
import { ApiClient, type FetchLike } from '../../api/http-client';
import { createScaleApi } from './api';

const requestId='01346b13-d170-49d4-bb18-281cf7fa5799';
const operatorId='018f0f65-5c14-7d0e-8000-000000000010';
const subjectId='018f0f65-5c14-7d0e-8000-000000000012';
const session={requestId,subjectId,remainingMs:52_000,status:'waiting',grams:null};
const view={operatorId,online:true,members:[{id:subjectId,name:'小明'},{id:operatorId,name:'张三'}],session};
const signal=new AbortController().signal;
const ok=(data:unknown)=>new Response(JSON.stringify({ok:true,data,requestId:'mock',serverTime:'2026-12-20T00:00:00Z'}));

test('称重使用当前会话和 CSRF，开始与取消只提交本次请求所需字段',async()=>{
  const fetch=vi.fn<FetchLike>(async path=>ok(path==='/api/v1/scale'?view:session));
  const api=createScaleApi(new ApiClient({fetch,csrfToken:'fictional-token'}));
  const serverMs=Date.parse('2026-12-20T00:00:00Z');
  const clock=vi.spyOn(Date,'now').mockReturnValue(serverMs+130_000);
  try {
    expect(await api.load(signal)).toEqual({...view,serverOffsetMs:-130_000});
  } finally {
    clock.mockRestore();
  }
  const deadlineMs=serverMs+60_000;
  await api.start({requestId,subjectId,deadlineMs},signal);
  await api.cancel(requestId,signal);
  expect(fetch.mock.calls.map(([path,init])=>[path,init?.method,init?.body])).toEqual([
    ['/api/v1/scale','GET',undefined],
    ['/api/v1/scale/start','POST',JSON.stringify({requestId,subjectId,deadlineMs})],
    ['/api/v1/scale/cancel','POST',JSON.stringify({requestId})],
  ]);
  for (const [,init] of fetch.mock.calls) {
    expect(init).toMatchObject({signal,credentials:'same-origin',cache:'no-store'});
    if (init?.method==='POST') expect(new Headers(init.headers).get('x-csrf-token')).toBe('fictional-token');
  }
  await expect(api.start({requestId,subjectId,operatorId} as {requestId:string;subjectId:string},signal)).rejects.toThrow();
  await expect(api.cancel('not-a-request',signal)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('不接受缺失成员、异常读数或与本次请求不匹配的结果',async()=>{
  for (const data of [
    {...view,members:[view.members[0]]}, {...view,members:[view.members[1]]},
    {...view,session:{...session,grams:31_010}}, {...view,session:{...session,status:'completed'}},
    {...view,session:{...session,remainingMs:60_001}},
  ]) {
    const api=createScaleApi(new ApiClient({fetch:async()=>ok(data)}));
    await expect(api.load(signal)).rejects.toMatchObject({code:'INVALID_API_RESPONSE'});
  }
  const api=createScaleApi(new ApiClient({fetch:async()=>ok(session)}));
  await expect(api.start({requestId,subjectId:operatorId},signal)).rejects.toMatchObject({code:'INVALID_API_RESPONSE'});
  await expect(api.cancel(crypto.randomUUID(),signal)).rejects.toMatchObject({code:'INVALID_API_RESPONSE'});
});
