import { expect,test,vi } from 'vitest';
import { ApiClient, type FetchLike } from '../../api/http-client';
import { familyFixture } from './fixture.test-data';
import { createFamilyApi } from './api';

const key='018f0f65-5c14-7d0e-8000-000000000011';
const response=(data:unknown)=>new Response(JSON.stringify({ok:true,data,requestId:'one',serverTime:'2026-12-20T00:00:00Z'}));
test('只读取同源家庭数据，提交带版本、会话校验和幂等键，不能伪造操作者',async()=>{
  const family=familyFixture(),fetch=vi.fn<FetchLike>(async()=>response(family));
  const api=createFamilyApi(new ApiClient({fetch,csrfToken:'test-token'}));
  const signal=new AbortController().signal;
  const loaded=await api.load(signal);
  expect(loaded).toEqual(family);
  expect(fetch).toHaveBeenCalledWith('/api/v1/family',expect.objectContaining({credentials:'same-origin',cache:'no-store',signal}));
  const action={type:'create',displayName:'小满',kind:'managed'} as const;
  await api.write(action,loaded.version,key,signal);
  const [url,init]=fetch.mock.calls[1]!;
  expect(url).toBe('/api/v1/family/actions');
  expect(new Headers(init?.headers).get('x-csrf-token')).toBe('test-token');
  expect(JSON.parse(String(init?.body))).toEqual({schemaVersion:1,expectedVersion:'1',clientActionKey:key,action});
  await expect(api.write({...action,operatorId:'other'} as typeof action,loaded.version,key,signal)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('头像用单独的上传接口，不成为聊天附件',async()=>{
  const family=familyFixture(),fetch=vi.fn<FetchLike>(async()=>response(family));
  const api=createFamilyApi(new ApiClient({fetch,csrfToken:'test-token'}));
  const avatar=new Blob(['synthetic'],{type:'image/webp'});
  await api.avatar(family.operatorId,avatar,'1',key,new AbortController().signal);
  const [url,init]=fetch.mock.calls[0]!;
  expect(url).toBe('/api/v1/family/members/'+family.operatorId+'/avatar');
  expect(init?.body).toBe(avatar);
  const h=new Headers(init?.headers);
  expect([h.get('x-csrf-token'),h.get('x-client-action-key'),h.get('x-expected-version'),h.get('content-type')]).toEqual(['test-token',key,'1','image/webp']);
});

test('拒绝以非管理员身份返回的家庭快照',async()=>{
  const data=familyFixture();
  data.operatorId=data.members[1]!.id;
  const api=createFamilyApi(new ApiClient({fetch:async()=>response(data)}));
  await expect(api.load(new AbortController().signal)).rejects.toMatchObject({code:'FORBIDDEN'});
});
