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
    expect(params.get('favorites')).toBe('1');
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
  await page.route('**/api/v1/conversations/current/messages/context',route=>{
    const request=route.request();
    expect(request.headers()['x-csrf-token']).toBe(fixtureToken);
    const {direction,messageId}=request.postDataJSON();
    const start=direction==='around'?4:direction==='older'?1:25;
    const end=direction==='around'?24:direction==='older'?3:40;
    expect(messageId).toBe(message(direction==='around'?14:direction==='older'?4:24).id);
    const items=Array.from({length:end-start+1},(_,i)=>i+start===14?message(14,'早餐搭配可以加一个**鸡蛋**。'):message(i+start));
    return route.fulfill({json:api({items,hasOlder:start>1,hasNewer:end<40})});
  });
  await page.locator('.history-jump').first().click();
  const target=page.locator('[aria-current="location"]');
  await expect(target.locator('strong')).toHaveText('鸡蛋');
  await expect(target).toBeInViewport();
  await page.screenshot({path:testInfo.outputPath('position.png')});
  const context=page.locator('.conversation-position');
  await context.locator('.older-messages').click();
  await expect(context.locator('.message-row')).toHaveCount(24);
  await context.getByRole('button',{name:'查看后续消息'}).click();
  await expect(context.locator('.message-row')).toHaveCount(40);
  await page.goBack();
  await expect(page.getByLabel('搜索内容')).toHaveValue(' 早餐 ');
  await expect(page.locator('.history-item')).toHaveCount(2);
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

test('星标位于喇叭左边，失败重试，搜索收藏并回原处取消，保留聊天草稿',async({page},testInfo)=>{
  await setup(page);
  let saved=false;
  let writes=0;
  await page.route('**/api/v1/conversations/current/messages/favorite',route=>{
    expect(route.request().headers()['x-csrf-token']).toBe(fixtureToken);
    const body=route.request().postDataJSON();
    expect(body).toEqual({messageId:message(40).id,favorite:!saved});
    if(++writes===1) return route.abort();
    saved=body.favorite;
    return route.fulfill({json:api(body)});
  });
  const filters:unknown[]=[];
  await page.route('**/api/v1/conversations/current/messages/search',route=>{
    filters.push(route.request().postDataJSON());
    return route.fulfill({json:api({items:saved?[{...message(40),favorite:true}]:[],hasMore:false})});
  });
  await page.route('**/api/v1/conversations/current/messages/context',route=>{
    expect(route.request().postDataJSON()).toEqual({messageId:message(40).id,direction:'around'});
    return route.fulfill({json:api({items:[message(39),{...message(40),favorite:saved}],hasOlder:true,hasNewer:false})});
  });
  const row=page.locator('.message-row').last();
  const star=row.locator('.favorite-star');
  const speaker=row.getByRole('button',{name:'播放回复'});
  await expect(star).toHaveAttribute('aria-pressed','false');
  expect((await speaker.boundingBox())!.x-(await star.boundingBox())!.x).toBeGreaterThanOrEqual(44);
  await page.getByLabel('消息',{exact:true}).fill('聊天草稿');
  await star.click();
  await expect(row.getByRole('alert')).toBeVisible();
  await expect(star).toHaveAttribute('aria-pressed','false');
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed','true');
  await expect(row.getByRole('alert')).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath('star.png')});
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('button',{name:'收藏对话'}).click();
  await expect(page.locator('.history-item')).toHaveCount(1);
  await page.getByLabel('搜索内容').fill('第40条');
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  await expect(page.locator('.history-preview mark')).toHaveText('第40条');
  expect(filters).toEqual([{favoritesOnly:true,limit:20},{favoritesOnly:true,query:'第40条',limit:20}]);
  await page.locator('.history-jump').click();
  const target=page.locator('[aria-current="location"]');
  await expect(target).toBeInViewport();
  await expect(page.getByText('第39条消息',{exact:true}).filter({visible:true})).toBeVisible();
  await target.getByRole('button',{name:'取消收藏'}).click();
  await expect(target.locator('.favorite-star')).toHaveAttribute('aria-pressed','false');
  await page.getByRole('button',{name:'返回',exact:true}).click();
  await expect(page.getByText(/没有找到匹配/)).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('消息',{exact:true})).toHaveValue('聊天草稿');
  await expect(star).toHaveAttribute('aria-pressed','false');
  expect(writes).toBe(3);
});

test('历史原文定位重试，跳回最新聊天，离线时禁止收藏',async({page})=>{
  await setup(page);
  let attempts=0;
  await page.route('**/api/v1/conversations/current/messages/context',route=>{
    if(++attempts===1) return route.abort();
    return route.fulfill({json:api({items:[message(21),message(22)],hasOlder:true,hasNewer:true})});
  });
  await page.getByLabel('消息',{exact:true}).fill('保留草稿');
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('button',{name:'历史对话'}).click();
  await page.locator('.history-jump').last().click();
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.locator('[aria-current="location"]')).toContainText('第21条消息');
  await page.getByRole('button',{name:'回到最新聊天'}).click();
  await expect(page.getByLabel('消息',{exact:true})).toHaveValue('保留草稿');
  await expect(page.locator('.message-row').last()).toBeInViewport();
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await expect(page.locator('.favorite-star').last()).toBeDisabled();
});
