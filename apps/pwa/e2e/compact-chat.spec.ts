import {expect,test} from '@playwright/test';
const api=(data:unknown)=>({ok:true,data,requestId:'fixture',serverTime:'2026-10-26T00:00:00.000Z'});
test('compact controls, expandable coverage and real activity remain usable on a small screen',async({page},testInfo)=>{
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>{Object.defineProperty(window,'EventSource',{value:class extends EventTarget{constructor(){super();setTimeout(()=>this.dispatchEvent(new Event('open')),0);}close(){}}});});
 let status='calling_model';let replyMatches=false;
 const conversation={id:'018f0f65-5c14-7d0e-8000-000000000001',latestSequenceNo:'2',processingVersion:'1',eventWatermark:'0'};
 await page.route('**/api/v1/session',route=>route.fulfill({json:api({memberName:'虚构成员',deviceName:'测试设备',timezone:'Asia/Shanghai',features:['chat'],csrfToken:'fictional-csrf-token-with-at-least-thirty-two-characters'})}));
 await page.route('**/api/v1/ui-preferences',route=>route.fulfill({json:api({memberAvatar:null,assistantAvatar:null,fontScale:'system',version:1})}));
 await page.route('**/api/v1/conversations/current/state',route=>route.fulfill({json:api({conversation,activeRuns:[{id:'018f0f65-5c14-7d0e-8000-000000000004',triggerMessageId:'018f0f65-5c14-7d0e-8000-000000000002',status,processingVersion:'1',userMessageKey:'analyzing',entityVersion:'1'}],attachments:[],confirmations:[]})}));
 await page.route('**/api/v1/conversations/current/messages*',route=>route.fulfill({json:api({items:[{id:'018f0f65-5c14-7d0e-8000-000000000003',sequenceNo:'2',role:'assistant',...(replyMatches?{runId:'018f0f65-5c14-7d0e-8000-000000000004'}:{}),createdAt:'2026-10-26T00:00:01.000Z',content:{kind:'text',text:'可以结合份量粗略估算热量。\n\n资料提示：部分历史资料未纳入本次分析，结论可能不完整；可缩小问题范围后再问。'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[]},{id:'018f0f65-5c14-7d0e-8000-000000000002',sequenceNo:'1',role:'user',createdAt:'2026-10-26T00:00:00.000Z',content:{kind:'text',text:'今天午餐吃了一碗面。'},attachments:[],deliveryState:'saved'}],hasMore:false})}));
 await page.goto('/');
 await expect(page.getByText('正在回复…')).toBeVisible();
 await expect(page.locator('.message-sender')).toHaveCount(0);
 await expect(page.getByText('已保存',{exact:true})).toHaveCount(0);
 const play=page.getByRole('button',{name:'播放回复'}),info=page.getByRole('button',{name:'查看资料范围提示'});
 for(const control of [play,info]){const box=await control.boundingBox();expect(box!.width).toBeGreaterThanOrEqual(44);expect(box!.height).toBeGreaterThanOrEqual(44);await expect(control).toHaveText('');}
 await expect(page.locator('.message-coverage')).toHaveCount(0);
 await info.click();await expect(page.locator('.message-coverage')).toBeVisible();await info.click();
 await page.screenshot({path:testInfo.outputPath('compact-chat.png'),fullPage:true});
 await page.emulateMedia({reducedMotion:'reduce'});
 await expect(page.locator('.typing-dots i').first()).toHaveCSS('animation-duration','1e-05s');
 await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
 await expect(page.getByText('正在回复…')).toHaveCount(0);
 status='completed';await page.reload();await expect(play).toBeVisible();await expect(page.getByText('正在回复…')).toBeVisible();
 replyMatches=true;await page.reload();await expect(play).toBeVisible();await expect(page.getByText('正在回复…')).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
