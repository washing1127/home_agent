import {expect,test,type Page} from '@playwright/test';

const api=(data:unknown)=>({ok:true,data,requestId:'history-fixture',serverTime:'2026-12-20T01:00:00.000Z'});
const message=(n:number,text='第'+n+'条消息')=>({
  id:'018f0f65-5c14-7d0e-8000-'+String(n).padStart(12,'0'),sequenceNo:String(n),role:n%2?'user':'assistant',
  createdAt:'2026-12-20T01:00:00.000Z',content:{kind:'text',text},attachments:[],deliveryState:'saved',
  ...(n%2?{}:{assistantState:'complete',cards:[]}),
});
const newest=Array.from({length:20},(_,index)=>message(40-index));
const fixtureToken='fictional-csrf-history-01234567890123456789';
async function setup(page:Page) {
  await page.setViewportSize({width:320,height:640});
  await page.addInitScript(()=>{
    Object.defineProperty(window,'EventSource',{value:class extends EventTarget {
      constructor(){super();setTimeout(()=>this.dispatchEvent(new Event('open')),0);}
      close(){}
    }});
  });
  await page.route('**/api/v1/session',route=>route.fulfill({json:api({memberName:'虚构成员',deviceName:'测试设备',timezone:'Asia/Shanghai',features:['chat'],csrfToken:fixtureToken})}));
  await page.route('**/api/v1/ui-preferences',route=>route.fulfill({json:api({memberAvatar:null,assistantAvatar:null,fontScale:'extra_large',version:1})}));
  const conversation={id:'018f0f65-5c14-7d0e-8000-000000000099',latestSequenceNo:'40',processingVersion:'1',eventWatermark:'0'};
  await page.route('**/api/v1/conversations/current/state',route=>route.fulfill({json:api({conversation,activeRuns:[],confirmations:[],attachments:[]})}));
  let attempts=0;
  await page.route('**/api/v1/conversations/current/messages?*',route=>{
    const params=new URL(route.request().url()).searchParams;
    expect(params.get('limit')).toBe('20');
    if(!params.has('cursor')) return route.fulfill({json:api({items:newest,hasMore:true,nextCursor:'older'})});
    expect(params.get('cursor')).toBe('older');
    if(++attempts===1) return route.abort();
    return route.fulfill({json:api({items:[message(20),message(19)],hasMore:false})});
  });
  await page.goto('/');
  await expect(page.locator('.message-row')).toHaveCount(20);
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(100);
  return ()=>attempts;
}

test('顶部继续下拉才加载，失败后重试保留阅读位置和草稿',async({page})=>{
  const attempts=await setup(page);
  await page.getByLabel('消息',{exact:true}).fill('草稿');
  await page.evaluate(()=>window.scrollTo(0,0));
  const earlier=page.getByText('第21条消息',{exact:true});
  await expect(earlier).toBeInViewport();
  expect(attempts()).toBe(0);
  const pull=async(distance:number)=>page.locator('.chat-screen').evaluate((element,dy)=>{
    for(const [name,y] of [['touchstart',140],['touchmove',140+dy],['touchend',140+dy]] as const) {
      const touches=name==='touchend'?[]:[new Touch({identifier:1,target:element,clientX:120,clientY:y})];
      element.dispatchEvent(new TouchEvent(name,{touches,bubbles:true,cancelable:true}));
    }
  },distance);
  await pull(20);
  expect(attempts()).toBe(0);
  await pull(90);
  const retry=page.getByRole('button',{name:/加载失败/});
  await expect(retry).toBeVisible();
  const before=(await earlier.boundingBox())!.y;
  await retry.click();
  await expect(page.locator('.message-row')).toHaveCount(22);
  await expect.poll(async()=>Math.abs((await earlier.boundingBox())!.y-before)).toBeLessThan(2);
  await expect(page.getByLabel('消息',{exact:true})).toHaveValue('草稿');
  expect(attempts()).toBe(2);
  await expect(page.locator('.older-messages')).toHaveCount(0);
  await page.evaluate(()=>window.scrollTo(0,0));
  await expect(page.getByText('第19条消息',{exact:true})).toBeInViewport();
});

test('按本地日期和关键词查询，支持详情和翻页，返回不清空聊天',async({page},testInfo)=>{
  await setup(page);
  const searches:unknown[]=[];
  await page.route('**/api/v1/conversations/current/messages/search',route=>{
    const request=route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()['x-csrf-token']).toBe(fixtureToken);
    searches.push(request.postDataJSON());
    return route.fulfill({json:api(searches.length===1
      ?{items:[message(14,'早餐搭配可以加一个**鸡蛋**。')],hasMore:true,nextCursor:'more'}
      :{items:[message(13,'早餐吃的是小米粥。')],hasMore:false})});
  });
  await page.getByLabel('消息',{exact:true}).fill('未发送的文字');
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('button',{name:'历史对话'}).click();
  await expect(page.getByText('第40条消息',{exact:true}).filter({visible:true})).toBeVisible();
  await page.getByLabel('搜索内容').fill(' 早餐 ');
  await page.getByLabel('日期').fill('2026-12-20');
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  await expect(page.locator('.history-item')).toHaveCount(1);
  expect(page.url()).toMatch(/\/#history$/);
  await page.getByRole('button',{name:'查看更多'}).click();
  await expect(page.locator('.history-item')).toHaveCount(2);
  const filters={query:'早餐',from:'2026-12-19T16:00:00.000Z',until:'2026-12-20T16:00:00.000Z',limit:20};
  expect(searches).toEqual([filters,{...filters,cursor:'more'}]);
  await page.locator('summary').first().click();
  await expect(page.locator('.history-body strong')).toHaveText('鸡蛋');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({path:testInfo.outputPath('search.png')});
  await page.goBack();
  await expect(page.getByLabel('消息',{exact:true})).toHaveValue('未发送的文字');
  await expect(page.locator('.history-page')).toHaveCount(0);
});

test('只输入关键词也能查，失效后清空历史和搜索词',async({page})=>{
  await setup(page);
  let attempts=0;
  await page.route('**/api/v1/conversations/current/messages/search',route=>{
    expect(route.request().postDataJSON()).toEqual({query:'运动',limit:20});
    if(++attempts===1) return route.fulfill({json:api({items:[],hasMore:false})});
    return route.fulfill({status:401,json:{ok:false,error:{code:'AUTH_SESSION_INVALID',message:'请重新登录',retryable:false},requestId:'expired',serverTime:'2026-12-20T00:00:00.000Z'}});
  });
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('button',{name:'历史对话'}).click();
  await page.getByLabel('搜索内容').fill('运动');
  const search=page.getByRole('button',{name:'搜索',exact:true});
  await search.click();
  await expect(page.getByText(/没有找到匹配/)).toBeVisible();
  await search.click();
  await expect(page.getByLabel('用户名')).toBeVisible();
  await expect(page.locator('.history-item,.history-page,.message-row')).toHaveCount(0);
});

test('只选日期查询，网络失败后可按相同条件重试',async({page})=>{
  await setup(page);
  let tries=0;
  await page.route('**/api/v1/conversations/current/messages/search',route=>{
    expect(route.request().postDataJSON()).toEqual({from:'2026-12-19T16:00:00.000Z',until:'2026-12-20T16:00:00.000Z',limit:20});
    if(++tries===1) return route.abort();
    return route.fulfill({json:api({items:[{...message(12,'**午餐**记录'),assistantState:'superseded'}],hasMore:false})});
  });
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('button',{name:'历史对话'}).click();
  await page.getByLabel('日期').fill('2026-12-20');
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.getByText('旧回复，已停止')).toBeVisible();
  await expect(page.locator('.history-preview')).toHaveText('午餐记录');
  await page.getByRole('button',{name:'重置'}).click();
  await expect(page.getByLabel('日期')).toHaveValue('');
  await expect(page.locator('.history-item')).toHaveCount(20);
  expect(tries).toBe(2);
});
