import { expect, test, type Page, type Route } from '@playwright/test';
import { familyFixture } from '../src/features/family/fixture.test-data';
import type { FamilyRequest } from '@home-health/contracts';

const meta = {requestId:'test-family', serverTime:'2026-12-20T00:00:00.000Z'};
const ok = (data:unknown) => ({json:{...meta,ok:true,data}});
const fail = (route:Route,status:number,code:string,message:string) =>
  route.fulfill({status,json:{...meta,ok:false,error:{code,message,retryable:status>=500}}});
const button = (page: Page,name:string|RegExp) => page.getByRole('button',{name,exact:typeof name==='string'});
const click = (page:Page,name:string|RegExp) => button(page,name).click();
const csrfToken = 'fictional-csrf-token-with-at-least-thirty-two-characters';

async function setup(page:Page, admin=true, width=390) {
  const family=familyFixture();
  const session={memberName:'张三',deviceName:'测试手机',timezone:'Asia/Shanghai',features:admin?['chat','family_admin']:['chat'],csrfToken};
  await page.setViewportSize({width,height:844});
  await page.route('**/api/v1/session',r=>r.fulfill(ok(session)));
  await page.route('**/api/v1/conversations/current/messages*',r=>r.fulfill(ok({items:[],hasMore:false})));
  await page.route('**/api/v1/conversations/current/state',r=>r.fulfill(ok({
    conversation:{id:family.operatorId,latestSequenceNo:'0',processingVersion:'1',eventWatermark:'0'},
    activeRuns:[],attachments:[],confirmations:[],
  })));
  await page.route('**/api/v1/ui-preferences',r=>r.fulfill(ok({memberAvatar:null,assistantAvatar:null,fontScale:width===320?'extra_large':'system',version:1})));
  await page.route('**/api/v1/events*',()=>{});
  await page.route('**/api/v1/family',r=>r.fulfill(ok(family)));
  return family;
}
async function open(page:Page) {
  await page.goto('/');
  await page.getByLabel('消息').fill('聊天草稿');
  await click(page,'打开菜单');
  await click(page,'家庭管理');
  await expect(button(page,'添加成员')).toBeVisible();
}

test('普通成员和旧版服务都不开放入口，直接输入地址也不读取家庭',async({page})=>{
  await setup(page,false);
  let reads=0;
  await page.route('**/api/v1/family',r=>{reads++;return r.abort();});
  await page.goto('/#family');
  await click(page,'打开菜单');
  await expect(button(page,'家庭管理')).toHaveCount(0);
  expect(reads).toBe(0);
});

test('保存失败保留输入，离线不提交，重试复用操作键，返回保留聊天草稿',async({page})=>{
  const family=await setup(page);
  const attempts:FamilyRequest[]=[];
  await page.route('**/api/v1/family/actions',async r=>{
    const body:FamilyRequest=r.request().postDataJSON();
    attempts.push(body);
    expect(r.request().headers()['x-csrf-token']).toBe(csrfToken);
    if(attempts.length===1)return fail(r,503,'TEMPORARILY_UNAVAILABLE','暂时无法保存，请重试。');
    family.members.push({...family.members[3]!,id:'018f0f65-5c14-7d0e-8000-000000000015',displayName:'小满',preferredName:'小满'});
    return r.fulfill(ok({...family,version:'2'}));
  });
  await open(page);
  await click(page,'添加成员');
  await page.getByLabel('姓名').fill('小明');
  await expect(page.getByText(/已有同名成员/)).toBeVisible();
  await page.getByLabel('姓名').fill('小满');
  await page.context().setOffline(true);
  await expect(button(page,'添加成员')).toBeDisabled();
  await page.context().setOffline(false);
  await expect(button(page,'添加成员')).toBeEnabled();
  expect(attempts).toHaveLength(0);
  await click(page,'添加成员');
  await expect(page.getByRole('alert')).toContainText('暂时无法保存');
  await expect(page.getByLabel('姓名')).toHaveValue('小满');
  await button(page,'添加成员').evaluate(el=>{(el as HTMLButtonElement).click();(el as HTMLButtonElement).click();});
  await expect(button(page,/小满/)).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[1]?.action).toEqual({type:'create',kind:'managed',displayName:'小满'});
  await click(page,'返回');
  await expect(page.getByLabel('消息')).toHaveValue('聊天草稿');
});

const fits = async (page:Page) => {
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
};
test('手机浏览三个列表和成员资料，返回键逐级退回，称呼按说话人保存',async({page},testInfo)=>{
  const family=await setup(page);
  const capture=async(name:string)=>{
    await fits(page);
    await page.screenshot({path:testInfo.outputPath(name+'.png')});
  };
  await open(page);
  await capture('members');
  await click(page,/小明/);
  await expect(page.getByRole('heading',{name:'成员资料'})).toBeVisible();
  await capture('profile');
  await click(page,'家庭关系');
  await expect(page.getByText('张三是小明的爸爸')).toBeVisible();
  await page.goBack();
  await expect(button(page,'编辑资料')).toBeVisible();
  await click(page,'返回');
  await click(page,'关系');
  await expect(page.getByText('小雨是小明的妹妹')).toBeVisible();
  await capture('relations');
  await click(page,'称呼');
  await expect(button(page,'添加称呼')).toBeVisible();
  await capture('aliases');
  await click(page,/张三.*老大/);
  await click(page,'添加称呼');
  await page.getByLabel('称呼哪位家人').selectOption({label:'小雨'});
  await page.getByLabel('怎么叫').fill('小宝');
  await expect(page.getByText('张三说「小宝」时，指的是小雨。')).toBeVisible();
  await capture('alias-form');
  await page.route('**/api/v1/family/actions',r=>{
    const alias={speakerId:family.operatorId,targetId:family.members[3]!.id,alias:'小宝'};
    expect(r.request().postDataJSON().action).toEqual({type:'add_alias',...alias});
    return r.fulfill(ok({...family,version:'2',aliases:[...family.aliases,alias]}));
  });
  await click(page,'保存称呼');
  await expect(button(page,'移除对小雨的称呼「小宝」')).toBeVisible();
  await expect(page.getByText(/宝贝/)).toHaveCount(0);
});

test('窄屏特大字体下开通独立登录和更换头像，不上传聊天附件',async({page},testInfo)=>{
  const family=await setup(page,true,320);
  const target=family.members[2]!;
  let attachments=0;
  await page.route('**/api/v1/attachments',r=>{attachments++;return r.abort();});
  await page.route('**/api/v1/family/actions',r=>{
    expect(r.request().postDataJSON().action).toEqual({type:'enable_login',memberId:target.id,username:'ming'});
    target.username='ming';
    target.kind='login_capable';
    family.version='2';
    return r.fulfill(ok(family));
  });
  await page.route('**/api/v1/family/members/*/avatar',r=>{
    const headers=r.request().headers();
    expect(r.request().url()).toContain(target.id+'/avatar');
    expect(headers['x-expected-version']).toBe('2');
    expect(headers['content-type']).toBe('image/webp');
    expect(r.request().postDataBuffer()?.toString('ascii',8,12)).toBe('WEBP');
    target.avatarUrl='/api/v1/avatar-assets/'+target.id+'/content';
    return r.fulfill(ok({...family,version:'3'}));
  });
  const buffer=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  await page.route('**/api/v1/avatar-assets/*/content',r=>r.fulfill({contentType:'image/png',body:buffer}));
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-font-scale','extra_large');
  await fits(page);
  await page.screenshot({path:testInfo.outputPath('narrow.png')});
  await click(page,/小明/);
  await expect(button(page,'开通独立登录')).toBeVisible();
  await fits(page);
  await click(page,'开通独立登录');
  await page.getByLabel('登录用户名').fill('ming');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await fits(page);
  await click(page,'确认开通');
  await expect(page.getByText('独立成员 · 已启用')).toBeVisible();
  await click(page,'更换头像');
  await page.getByLabel('选择头像').setInputFiles({name:'fictional.png',mimeType:'image/png',buffer});
  await expect(page.getByAltText('新头像预览')).toBeVisible();
  await fits(page);
  await click(page,'保存头像');
  await expect(page.getByAltText('小明头像')).toBeVisible();
  expect(attachments).toBe(0);
});

test('关系修改只交一次，旧版本冲突时先核对再操作',async({page},testInfo)=>{
  const family=await setup(page,true,412);
  const previous=family.relationships[3]!;
  let requests=0;
  await page.route('**/api/v1/family/actions',r=>{
    const action=r.request().postDataJSON().action;
    expect(action).toEqual({type:'replace_relation',previous,relation:{...previous,subjectId:family.members[1]!.id}});
    requests++;
    family.version='2';
    family.relationships.pop();
    return fail(r,409,'STATE_CONFLICT','家庭资料已变更，请刷新后重试。');
  });
  await open(page);
  await click(page,'关系');
  await click(page,'张三是小雨的爸爸');
  await page.getByLabel('家长').selectOption({label:'李四'});
  await expect(page.getByText(/李四是小雨的妈妈/)).toBeVisible();
  await fits(page);
  await page.screenshot({path:testInfo.outputPath('relation-form.png')});
  await click(page,'保存修改');
  await expect(page.getByRole('alert')).toContainText('已变更');
  await expect(button(page,'保存修改')).toBeDisabled();
  await expect(page.getByLabel('家长')).toHaveValue(family.members[1]!.id);
  await click(page,'放弃本次修改，刷新列表');
  await expect(page.getByText('已登记 · 3 条')).toBeVisible();
  expect(requests).toBe(1);
});

for (const expired of [true,false]) test(expired?'管理中登录过期，清空资料后要求重新登录':'权限收回，关闭页面且不再提供菜单入口',async({page})=>{
  await setup(page);
  await open(page);
  await click(page,/李四/);
  await click(page,'停用成员');
  await page.route('**/api/v1/family/actions',r=>expired
    ? fail(r,401,'AUTH_SESSION_INVALID','登录已失效')
    : fail(r,403,'FORBIDDEN','无权操作'));
  await click(page,'确认停用');
  await expect(page.getByRole('heading',{name:expired?'登录家庭助手':'家庭助手'})).toBeVisible();
  if(expired){
    await page.route('**/api/v1/auth/login',r=>r.fulfill(ok({memberName:'其他成员',deviceName:'手机',timezone:'Asia/Shanghai',features:['chat'],csrfToken})));
    await page.getByLabel('用户名').fill('other');
    await click(page,'登录');
    await expect(page.getByLabel('消息')).toHaveValue('');
  }
  await page.goBack();
  await click(page,'打开菜单');
  await expect(button(page,'家庭管理')).toHaveCount(0);
  await expect(page.getByText(/李四/)).toHaveCount(0);
});

test('网络慢时从表单按手机返回，保存完成不会跳走或丢失资料',async({page})=>{
  const family=await setup(page);
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  await page.route('**/api/v1/family/actions',async r=>{
    await pending;
    family.members[2]!.preferredName='明明';
    await r.fulfill(ok({...family,version:'2'}));
  });
  await open(page);
  await click(page,/小明/);
  await click(page,'编辑资料');
  await page.getByLabel('助理称呼').fill('明明');
  await click(page,'保存修改');
  await expect(button(page,'正在保存…')).toBeVisible();
  await page.goBack();
  await expect(button(page,'编辑资料')).toBeVisible();
  finish();
  await expect(page.getByText('已保存',{exact:true})).toBeVisible();
  await expect(page.getByText('明明',{exact:true})).toBeVisible();
  await expect(button(page,'编辑资料')).toBeVisible();
});

test('家庭首次读取暂时失败，手动重试后可修改自己的姓名',async({page})=>{
  const family=await setup(page);
  await page.route('**/api/v1/family',r=>fail(r,503,'TEMPORARILY_UNAVAILABLE','请稍后重试。'),{times:1});
  await page.goto('/');
  await click(page,'打开菜单');
  await click(page,'家庭管理');
  await expect(page.getByRole('alert')).toBeVisible();
  await click(page,'重新加载');
  await click(page,/张三/);
  await click(page,'编辑资料');
  await page.getByLabel('姓名').fill('张三丰');
  await page.route('**/api/v1/family/actions',r=>{
    family.members[0]!.displayName='张三丰';
    return r.fulfill(ok({...family,version:'2'}));
  });
  await click(page,'保存修改');
  await expect(button(page,'编辑资料')).toBeVisible();
  await click(page,'返回');
  await expect(button(page,'添加成员')).toBeVisible();
  await click(page,'返回');
  await click(page,'打开菜单');
  await expect(page.getByRole('dialog')).toContainText('张三丰');
});
