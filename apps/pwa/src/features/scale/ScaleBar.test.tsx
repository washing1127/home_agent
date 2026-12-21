// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SafeError } from '@home-health/contracts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ScaleBar } from './ScaleBar';
import { AppMenu } from '../settings/AppMenu';
import type { ScaleApi, ScaleSession } from './api';

const operatorId='018f0f65-5c14-7d0e-8000-000000000010';
const child='018f0f65-5c14-7d0e-8000-000000000012';
const requestId='01346b13-d170-49d4-bb18-281cf7fa5799';
const waiting={requestId,subjectId:child,remainingMs:60_000,status:'waiting',grams:null} satisfies ScaleSession;
type ScaleSnapshot = Awaited<ReturnType<ScaleApi['load']>>;
const view: ScaleSnapshot={serverOffsetMs:90_000,operatorId,online:true,members:[{id:child,name:'小明'},{id:operatorId,name:'张三'}],session:null};

function mockApi() {
  return {
    load:vi.fn<ScaleApi['load']>().mockResolvedValue(view),
    start:vi.fn<ScaleApi['start']>().mockImplementation(async ({requestId,subjectId})=>({...waiting,requestId,subjectId})),
    cancel:vi.fn<ScaleApi['cancel']>().mockResolvedValue({...waiting,status:'cancelled'}),
  };
}
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const select=()=>screen.getByRole('combobox',{name:'测量人'}) as HTMLSelectElement;
const flush=async (ms=0)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms);});
const show=async (api:ScaleApi,onExpired=vi.fn())=>{
  const mounted=render(<ScaleBar api={api} offline={false} onExpired={onExpired}/>);
  await flush();
  return mounted;
};
beforeEach(()=>{vi.useFakeTimers();});
afterEach(()=>{cleanup();vi.restoreAllMocks();sessionStorage.clear();vi.useRealTimers();});

test('默认登录人，一键开始，连续点击只发一次，按服务端状态提示上秤并显示公斤数',async()=>{
  const api=mockApi();
  await show(api);
  expect(select().value).toBe(operatorId);
  const start=button('开始称重');
  act(()=>{start.click();start.click();});
  await flush();
  expect(api.start).toHaveBeenCalledTimes(1);
  const input=api.start.mock.calls[0]![0];
  expect(input.subjectId).toBe(operatorId);
  expect(input.requestId).toMatch(/^[\da-f-]{14}4[\da-f-]{21}$/);
  expect(select().disabled).toBe(true);
  expect(screen.getByText(/请上秤站稳/)).toBeTruthy();
  api.load.mockResolvedValueOnce({...view,session:{...waiting,...input,status:'connected',remainingMs:31_000}});
  await flush(1500);
  expect(screen.getByText(/秤已连接/)).toBeTruthy();
  expect(screen.getByRole('timer').textContent).toContain('31 秒');
  api.load.mockResolvedValueOnce({...view,session:{...waiting,...input,status:'completed',grams:62_050,remainingMs:0}});
  await flush(1500);
  expect(screen.getByText('张三 · 62.05 公斤，已记录')).toBeTruthy();
  await flush(3000);
  expect(api.load).toHaveBeenCalledTimes(3);
  fireEvent.click(button('关闭称重结果'));
  expect(screen.queryByText(/公斤/)).toBeNull();
});

test('可替受管理成员称重，刷新后恢复，取消后迟到的轮询不能覆盖状态',async()=>{
  const api=mockApi();
  const first=await show(api);
  fireEvent.change(select(),{target:{value:child}});
  fireEvent.click(button('开始称重'));
  await flush();
  expect(api.start.mock.calls[0]![0].subjectId).toBe(child);
  first.unmount();
  let resolveLate!:(snapshot:ScaleSnapshot)=>void;
  const late=new Promise<ScaleSnapshot>(resolve=>{resolveLate=resolve;});
  api.load.mockResolvedValueOnce({...view,session:waiting}).mockReturnValueOnce(late);
  await show(api);
  expect(select().value).toBe(child);
  await flush(1500);
  fireEvent.click(button('取消称重'));
  await flush();
  expect(api.cancel.mock.calls[0]?.[0]).toBe(requestId);
  expect(api.load.mock.calls.at(-1)?.[0].aborted).toBe(true);
  resolveLate({...view,session:waiting});
  await flush();
  expect(screen.getByText('小明的称重已取消')).toBeTruthy();
  expect(select().value).toBe(operatorId);
});

test('未确认的开始请求先核对服务端，重试复用请求号，过期后开启新一轮',async()=>{
  const api=mockApi();
  api.start.mockRejectedValueOnce(new Error('lost'));
  await show(api);
  fireEvent.change(select(),{target:{value:child}});
  fireEvent.click(button('开始称重'));
  await flush();
  expect(screen.getByRole('alert').textContent).toContain('重试');
  expect(api.load).toHaveBeenCalledTimes(2);
  await flush(3400);
  fireEvent.click(button('开始称重'));
  await flush();
  const input=api.start.mock.calls[0]![0];
  expect(api.start.mock.calls[1]?.[0]).toEqual(input);
  expect(screen.getByRole('timer').textContent).toContain('57 秒');
  api.load.mockResolvedValueOnce({...view,session:{...waiting,...input,status:'expired',remainingMs:0}});
  await flush(1500);
  expect(screen.getByText(/60 秒内未收到稳定体重/)).toBeTruthy();
  fireEvent.click(button('开始称重'));
  await flush();
  expect(api.start.mock.calls[2]?.[0].requestId).not.toBe(input.requestId);
});

test('小智恢复在线后才可称重，手机断网期间不发起新请求',async()=>{
  const api=mockApi();
  api.load.mockResolvedValueOnce({...view,online:false});
  const mounted=await show(api);
  expect(screen.queryByText('开始称重')).toBeNull();
  await flush(10_000);
  expect(button('开始称重').disabled).toBe(false);
  mounted.rerender(<ScaleBar api={api} offline onExpired={vi.fn()}/>);
  expect(button('开始称重').disabled).toBe(true);
  await flush(10_000);
  expect(api.load).toHaveBeenCalledTimes(2);
});

test('会话变更或身份失效后不显示其他用户的数据',async()=>{
  const api=mockApi();
  api.load.mockResolvedValueOnce({...view,session:waiting}).mockResolvedValueOnce({...view,operatorId:child,session:{...waiting,status:'completed',grams:42_000}});
  const onExpired=vi.fn();
  const first=await show(api,onExpired);
  await flush(1500);
  expect(onExpired).toHaveBeenCalledOnce();
  expect(screen.queryByText(/公斤/)).toBeNull();
  first.unmount();
  api.load.mockRejectedValueOnce(new SafeError({code:'AUTH_SESSION_INVALID',category:'permission',retryable:false,userMessage:'登录已失效'}));
  await show(api,onExpired);
  expect(onExpired).toHaveBeenCalledTimes(2);
});

test('服务器时间校准到点击时，慢响应和后续轮询不能延长倒计时',async()=>{
  const api=mockApi();
  await show(api);
  await flush(12_345);
  const clicked=Date.now();
  api.start.mockImplementationOnce(async ({subjectId})=>{
    await new Promise(resolve=>setTimeout(resolve,3200));
    return {...waiting,requestId,subjectId};
  });
  vi.spyOn(crypto,'randomUUID').mockReturnValueOnce(requestId);
  fireEvent.click(button('开始称重'));
  await flush(3200);
  expect(api.start.mock.calls[0]?.[0].deadlineMs).toBe(clicked+90_000+60_000);
  expect(screen.getByRole('timer').textContent).toContain('57 秒');
  api.load.mockResolvedValue({...view,session:{...waiting,subjectId:operatorId,remainingMs:59_000}});
  await flush(1500);
  expect(screen.getByRole('timer').textContent).toContain('56 秒');
  await flush(56_000);
  expect(screen.getByText('正在核对称重结果…')).toBeTruthy();
});

test('开始请求超时后持续核对，迟到的结果自动恢复，不重复发送',async()=>{
  const api=mockApi();
  api.start.mockRejectedValueOnce(new Error('timeout'));
  await show(api);
  fireEvent.click(button('开始称重'));
  await flush();
  const request=api.start.mock.calls[0]![0];
  api.load.mockResolvedValueOnce(view).mockResolvedValueOnce({...view,session:{
    ...waiting,requestId:request.requestId,subjectId:operatorId,status:'completed',grams:61_500,remainingMs:0,
  }});
  await flush(3000);
  expect(screen.getByText('张三 · 61.5 公斤，已记录')).toBeTruthy();
  expect(api.start).toHaveBeenCalledOnce();
  expect(api.load).toHaveBeenCalledTimes(4);
  await flush(60_000);
  expect(api.load).toHaveBeenCalledTimes(4);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('菜单收起时继续核对正在进行的称重，再次进入可看结果且不会重复开始',async()=>{
  const api=mockApi();
  render(<AppMenu fontScale="system" onFontScaleChange={vi.fn()} onAvatarChange={vi.fn()}
    onMemoryManage={vi.fn()} onLogout={vi.fn()} scale={{api, onExpired:vi.fn()}}/>);
  await flush();
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.click(button('打开菜单'));
  const entry=button('称重');
  expect(entry.querySelector('svg')).toBeTruthy();
  fireEvent.click(entry);
  expect(api.start).not.toHaveBeenCalled();
  fireEvent.click(button('开始称重'));
  await flush();
  const started=api.start.mock.calls[0]![0];
  api.load.mockResolvedValueOnce({...view,session:{...waiting,...started,status:'completed',grams:60_150,remainingMs:0}});
  fireEvent.click(button('返回菜单'));
  expect(button('称重').textContent).toContain('进行中');
  fireEvent.click(button('关闭菜单'));
  await flush(1500);
  expect(screen.queryByText(/公斤/)).toBeNull();
  fireEvent.click(button('打开菜单'));
  expect(button('称重').textContent).toContain('查看结果');
  fireEvent.click(button('称重'));
  expect(screen.getByText('张三 · 60.15 公斤，已记录')).toBeTruthy();
  expect(api.load).toHaveBeenCalledTimes(2);
  expect(api.start).toHaveBeenCalledOnce();
  expect(api.cancel).not.toHaveBeenCalled();
});
