import {expect,test,type Page} from '@playwright/test';
const api=(data:unknown)=>({ok:true,data,requestId:'request-1',serverTime:'2026-09-20T00:00:00.000Z'});
async function mock(page:Page,fontScale:'system'|'standard'|'large'|'extra_large'){
 await page.route('**/api/v1/session',route=>route.fulfill({json:api({memberName:'小安',deviceName:'测试手机',timezone:'Asia/Shanghai',features:['chat'],csrfToken:'fictional-csrf-token-with-at-least-thirty-two-characters'})}));
 await page.route('**/api/v1/conversations/current',route=>route.fulfill({json:api({id:'018f0f65-5c14-7d0e-8000-000000000001',latestSequenceNo:'2',processingVersion:'1',eventWatermark:'0'})}));
 await page.route('**/api/v1/conversations/current/state',route=>route.fulfill({json:api({conversation:{id:'018f0f65-5c14-7d0e-8000-000000000001',latestSequenceNo:'2',processingVersion:'1',eventWatermark:'0'},activeRuns:[],attachments:[],confirmations:[]})}));
 await page.route('**/api/v1/ui-preferences',route=>route.fulfill({json:api({memberAvatar:null,assistantAvatar:null,fontScale,version:1})}));
 await page.route('**/api/v1/conversations/current/messages*',route=>route.fulfill({json:api({items:[{id:'018f0f65-5c14-7d0e-8000-000000000003',sequenceNo:'2',role:'assistant',createdAt:'2026-09-20T00:00:01.000Z',content:{kind:'text',text:'好的，我会帮你把重要信息整理清楚。'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[]},{id:'018f0f65-5c14-7d0e-8000-000000000002',sequenceNo:'1',role:'user',createdAt:'2026-09-20T00:00:00.000Z',content:{kind:'text',text:'帮我记一下，今天感觉不错。'},attachments:[],deliveryState:'saved'}],hasMore:false})}));
 await page.route('**/api/v1/events*',route=>route.fulfill({status:200,contentType:'text/event-stream',body:''}));
}
async function waitForStableVisual(page:Page){await expect(page.getByText('帮我记一下，今天感觉不错。')).toBeVisible();await expect(page.getByText('好的，我会帮你把重要信息整理清楚。')).toBeVisible();await expect(page.getByLabel('正在重连')).toBeVisible();await expect(page.getByText('正在重新连接；已经保存的内容不会丢失。')).toBeVisible();await page.evaluate(()=>window.scrollTo(0,0));}
for(const width of [320,390,412] as const)test(`${width}px mobile chat visual`,async({page})=>{await page.setViewportSize({width,height:760});await mock(page,'system');await page.goto('/');await waitForStableVisual(page);await expect(page).toHaveScreenshot(`chat-${width}.png`);});
const fontSizes={system:'18px',standard:'18px',large:'20.16px',extra_large:'22.5px'} as const;
for(const font of ['system','standard','large','extra_large'] as const)test(`390px ${font} font visual`,async({page})=>{await page.setViewportSize({width:390,height:760});await mock(page,font);await page.goto('/');await waitForStableVisual(page);await expect(page.locator('html')).toHaveCSS('font-size',fontSizes[font]);await expect(page).toHaveScreenshot(`font-${font}.png`);});

test('390px breakfast summary with a text-only food list',async({page})=>{
  await page.setViewportSize({width:390,height:760});
  await mock(page,'system');
  // Keep the simulated event stream pending so the initial online view stays stable.
  await page.route('**/api/v1/events*',()=>{});
  const reply = [
    '这顿早餐有主食、蛋白质和水果，搭配挺丰富。',
    '### 早餐清单',
    '| 食物 | 分量 |',
    '| --- | --- |',
    '| 全麦面包 | 2 片 |',
    '| 水煮蛋 | 1 个 |',
    '| 牛奶 | 半杯 |',
    '| 蓝莓 | 一小把 |',
    '',
    '**小建议**　如果上午容易饿，可以再加一点坚果。',
  ].join('\n');
  const saved = {createdAt:'2026-09-20T00:00:00.000Z',attachments:[],deliveryState:'saved'};
  await page.route('**/api/v1/conversations/current/messages*',route=>route.fulfill({json:api({items:[
    {...saved,id:'018f0f65-5c14-7d0e-8000-000000000003',sequenceNo:'2',role:'assistant',content:{kind:'text',text:reply},assistantState:'complete',cards:[]},
    {...saved,id:'018f0f65-5c14-7d0e-8000-000000000002',sequenceNo:'1',role:'user',content:{kind:'text',text:'帮我看看早餐搭配怎么样？'}},
  ],hasMore:false})}));
  await page.goto('/');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByLabel('在线')).toBeVisible();
  await expect(page).toHaveScreenshot('breakfast-390.png');
});
