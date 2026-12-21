import { expect, test, type Page } from '@playwright/test';
import type { ScaleSession } from '../src/features/scale/api';

const operatorId='018f0f65-5c14-7d0e-8000-000000000010';
const child='018f0f65-5c14-7d0e-8000-000000000012';
const members=[{id:child,name:'小明'},{id:operatorId,name:'李四'}];
const csrfToken='fictional-csrf-token-with-at-least-thirty-two-characters';
const ok=(data:unknown)=>({json:{ok:true,data,requestId:'scale-test',serverTime:'2026-12-20T10:20:30Z'}});

async function setup(page:Page,width:number) {
  await page.setViewportSize({width,height:740});
  await page.route('**/api/v1/session',r=>r.fulfill(ok({memberName:'李四',deviceName:'测试手机',timezone:'Asia/Shanghai',features:['chat'],csrfToken})));
  await page.route('**/api/v1/conversations/current/messages*',r=>r.fulfill(ok({items:[],hasMore:false})));
  await page.route('**/api/v1/conversations/current/state',r=>r.fulfill(ok({
    conversation:{id:operatorId,latestSequenceNo:'0',processingVersion:'1',eventWatermark:'0'},
    activeRuns:[],attachments:[],confirmations:[],
  })));
  await page.route('**/api/v1/ui-preferences',r=>r.fulfill(ok({memberAvatar:null,assistantAvatar:null,fontScale:width===320?'extra_large':'system',version:1})));
  await page.route('**/api/v1/events*',()=>{});
}

for (const width of [320,390]) test(`${width}px 普通成员可直接称重、取消、代家人称重并在刷新后查看结果`,async({page},testInfo)=>{
  await setup(page,width);
  let session: ScaleSession | null=null;
  const starts:{requestId:string;subjectId:string}[]=[];
  const rotated='fictional-rotated-token-with-at-least-thirty-two-characters';
  await page.route('**/api/v1/scale',route=>route.fulfill({
    ...ok({operatorId,online:true,members,session}),headers:{'x-csrf-token':rotated},
  }));
  await page.route('**/api/v1/scale/start',route=>{
    const input=route.request().postDataJSON();
    expect(route.request().headers()['x-csrf-token']).toBe(rotated);
    expect(Number.isInteger(input.deadlineMs)).toBe(true);
    expect(input.deadlineMs).toBeGreaterThanOrEqual(Date.parse('2026-12-20T10:21:30Z'));
    expect(input.deadlineMs).toBeLessThan(Date.parse('2026-12-20T10:22:00Z'));
    const {requestId,subjectId}=input;
    starts.push({requestId,subjectId});
    session={requestId,subjectId,status:'waiting',remainingMs:60_000,grams:null};
    return route.fulfill(ok(session));
  });
  await page.route('**/api/v1/scale/cancel',route=>{
    expect(route.request().postDataJSON()).toEqual({requestId:session?.requestId});
    session={...session!,status:'cancelled',remainingMs:0,grams:null};
    return route.fulfill(ok(session));
  });

  const capture=async (name:string)=>{
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(name+'.png')});
  };
  await page.goto('/');
  const who=page.getByRole('combobox',{name:'测量人'});
  const start=page.getByRole('button',{name:'开始称重'});
  const cancel=page.getByRole('button',{name:'取消称重'});
  const menu = page.getByRole('button',{name:'打开菜单'});
  const entry = page.getByRole('button',{name:'称重',exact:true});
  const openScale = async()=>{
    await menu.click();
    await expect(entry.locator('svg')).toBeVisible();
    await entry.click();
  };
  await expect(who).toHaveCount(0);
  await page.getByLabel('消息').fill('虚构聊天草稿');
  await menu.click();
  await capture('menu');
  await entry.click();
  await expect(who).toHaveValue(operatorId);
  expect(starts).toHaveLength(0);
  await capture('ready');
  await start.click();
  await expect(cancel).toBeVisible();
  expect(starts[0]?.subjectId).toBe(operatorId);
  await cancel.click();
  await expect(page.getByText('李四的称重已取消')).toBeVisible();
  await expect(page.getByLabel('消息')).toHaveValue('虚构聊天草稿');
  await who.selectOption(child);
  await start.click();
  await expect(who).toBeDisabled();
  expect(starts[1]?.subjectId).toBe(child);
  expect(starts[1]?.requestId).not.toEqual(starts[0]?.requestId);
  await capture('waiting');
  await page.getByRole('button',{name:'关闭菜单'}).click();
  await expect(who).toHaveCount(0);
  await openScale();
  await expect(cancel).toBeVisible();
  expect(starts).toHaveLength(2);
  session={...starts[1]!,status:'connected',remainingMs:42_000,grams:null};
  await page.reload();
  await openScale();
  await expect(page.getByText(/秤已连接/)).toBeVisible();
  await expect(who).toHaveValue(child);
  session={...session,status:'completed',grams:27_150,remainingMs:0};
  await expect(page.getByText('小明 · 27.15 公斤，已记录')).toBeVisible();
  await capture('completed');
  await expect(who).toHaveValue(operatorId);
  await page.getByRole('button',{name:'关闭称重结果'}).click();
  await page.reload();
  await openScale();
  await expect(start).toBeVisible();
  await expect(page.getByText(/27.15 公斤/)).toHaveCount(0);
  expect(starts).toHaveLength(2);
});

test('未启用称重时不显示入口，聊天仍可使用',async({page})=>{
  await setup(page,390);
  await page.route('**/api/v1/scale',route=>route.fulfill({status:404,body:'Not found'}));
  const unavailable=page.waitForResponse('**/api/v1/scale');
  await page.goto('/');
  await unavailable;
  await page.getByLabel('消息').fill('虚构聊天草稿');
  await expect(page.getByRole('button',{name:'发送'})).toBeEnabled();
  await page.getByRole('button',{name:'打开菜单'}).click();
  await expect(page.getByText(/称重/)).toHaveCount(0);
});
