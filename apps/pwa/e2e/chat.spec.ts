import { HTTP_SECURITY_HEADERS } from '../../server/src/bootstrap/http-security';
import { expect, test, type Page } from '@playwright/test';

const api = (data: unknown) => ({ ok: true, data, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' });
const photo={name:'breakfast.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')};
const csrfToken = 'fictional-csrf-token-with-at-least-thirty-two-characters';

async function mockSignedInChat(page: Page) {
  await page.route('**/api/v1/session', route => route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken }) }));
  await page.route('**/api/v1/conversations/current', route => route.fulfill({ json: api({ id: '018f0f65-5c14-7d0e-8000-000000000001', latestSequenceNo: '0', processingVersion: '1', eventWatermark: '0' }) }));
  await page.route('**/api/v1/conversations/current/messages*', route => route.fulfill({ json: api({ items: [], hasMore: false }) }));
  await page.route('**/api/v1/conversations/current/state', route => route.fulfill({ json: api({ conversation: { id: '018f0f65-5c14-7d0e-8000-000000000001', latestSequenceNo: '0', processingVersion: '1', eventWatermark: '0' }, activeRuns: [], attachments: [], confirmations: [] }) }));
  await page.route('**/api/v1/ui-preferences', route => route.fulfill({ json: api({ memberAvatar: null, assistantAvatar: null, fontScale: 'system', version: 1 }) }));
  await page.route('**/api/v1/events*', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' }));
}

test('member can log in with only a username and send a text message', async ({ page }) => {
  let authenticated = false;
  await mockSignedInChat(page);
  await page.route('**/api/v1/session', route => authenticated ? route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken }) }) : route.fulfill({ status: 401, json: { ok: false, error: { code: 'AUTH_SESSION_INVALID', message: '登录已失效', retryable: false }, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' } }));
  await page.route('**/api/v1/auth/login', route => { expect(route.request().postDataJSON()).toEqual({schemaVersion:1,username:'alice'}); authenticated = true; return route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken }) }); });

  await page.goto('/');
  await page.getByLabel('用户名').fill('alice');
  await expect(page.getByLabel('密码')).toHaveCount(0);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByRole('heading', { name: '家庭助手' })).toBeVisible();

  await page.route('**/api/v1/conversations/current/messages', route => route.fulfill({ status: 202, json: api({ message: { id: '018f0f65-5c14-7d0e-8000-000000000002', originalText: '今天感觉不错', attachmentIds: [] }, run: { id: '018f0f65-5c14-7d0e-8000-000000000003', status: 'queued', processingVersion: '1' }, supersededRunIds: [] }) }));
  await page.getByLabel('消息').fill('今天感觉不错');
  await page.getByRole('button', { name: '发送' }).click();

  await expect(page.getByText('今天感觉不错')).toBeVisible();
  await expect(page.getByRole('img',{name:'消息已保存'})).toBeVisible();
});

test('320px extra-large chat fits long messages and scrolls wide tables without avatars', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await mockSignedInChat(page);
  await page.route('**/api/v1/ui-preferences', route => route.fulfill({ json: api({ memberAvatar: null, assistantAvatar: null, fontScale: 'extra_large', version: 1 }) }));
  await page.route('**/api/v1/conversations/current/messages*', route => route.fulfill({ json: api({ items: [
    { id: '018f0f65-5c14-7d0e-8000-000000000031', sequenceNo: '2', role: 'user', createdAt: '2026-09-20T00:00:01.000Z', content: { kind: 'text', text: '用户超长内容'.repeat(20) }, attachments: [], deliveryState: 'saved' },
    { id: '018f0f65-5c14-7d0e-8000-000000000030', sequenceNo: '1', role: 'assistant', createdAt: '2026-09-20T00:00:00.000Z', content: { kind: 'text', text: '助手超长内容'.repeat(20)+'\n\n|早餐|午餐|晚餐|加餐|\n|---|---|---|---|\n|谷物|面食|蔬菜|水果|' }, attachments: [], deliveryState: 'saved', assistantState: 'complete', cards: [] },
  ], hasMore: false }) }));
  await page.goto('/');
  await expect(page.locator('.message-row')).toHaveCount(2);
  await expect(page.locator('time.message-time')).toHaveCount(2);
  await expect(page.locator('time.message-time').first()).toHaveText('2026-09-20 08:00');
  await expect(page.locator('time.message-time').first()).toHaveCSS('color','rgb(82, 107, 100)');
  await expect(page.locator('.message-row .avatar')).toHaveCount(0);
  expect(await page.locator('.assistant-table').evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
  const layout = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    rows: [...document.querySelectorAll('.message-row')].map(row => {
      const bounds=row.getBoundingClientRect(), bubble=row.querySelector('.message')!.getBoundingClientRect();
      return bounds.left<=bubble.left && bubble.right<=bounds.right;
    })
  }));
  expect(layout.overflow).toBe(0);
  expect(layout.rows).toEqual([true, true]);
  const textbox=page.getByRole('textbox',{name:'消息'});
  expect((await textbox.boundingBox())?.width).toBeGreaterThanOrEqual(72);
  expect(await textbox.evaluate(element=>element.scrollHeight<=element.clientHeight)).toBe(true);
});

test('320px extra-large long attachment names remain inside the viewport',async({page})=>{
  await page.setViewportSize({width:320,height:640});await mockSignedInChat(page);
  await page.route('**/api/v1/ui-preferences',route=>route.fulfill({json:api({memberAvatar:null,assistantAvatar:null,fontScale:'extra_large',version:1})}));
  await page.route('**/api/v1/conversations/current/state',route=>route.fulfill({json:api({conversation:{id:'018f0f65-5c14-7d0e-8000-000000000001',latestSequenceNo:'0',processingVersion:'1',eventWatermark:'0'},activeRuns:[],confirmations:[],attachments:[{id:'018f0f65-5c14-7d0e-8000-000000000099',entityVersion:'2',fileName:'x'.repeat(500)+'.pdf',mediaType:'application/pdf',sizeBytes:100,uploadState:'stored',processingState:'failed'}]})}));
  await page.goto('/');await expect(page.getByText('原件已保存，处理失败')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
  await expect(page.getByRole('button',{name:/重试/})).toHaveCount(0);
});

test('a failed attachment upload stays visible with a retryable error', async ({ page }) => {
  await mockSignedInChat(page);
  let attempts = 0;
  await page.route('**/api/v1/attachments', route => { attempts += 1; return route.fulfill({ status: 413, json: { ok: false, error: { code: 'ATTACHMENT_TOO_LARGE', message: '文件太大', retryable: false }, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' } }); });
  await page.goto('/');

  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('dialog',{name:'家庭助手菜单'}).locator('input[accept="application/pdf"]').setInputFiles({ name: 'fictional-report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('fictional') });
  await expect(page.getByText('fictional-report.pdf', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('文件太大');
  await expect(page.getByRole('button', { name: '重试fictional-report.pdf' })).toBeVisible();
  await page.getByRole('button', { name: '重试fictional-report.pdf' }).click();
  await expect.poll(() => attempts).toBe(2);
});

test('拍照后可立刻发送，慢上传时不漏图，下一条不能抢先提交',async({page})=>{
  await mockSignedInChat(page);
  await page.route('/', async route => {
    const response = await route.fetch();
    await route.fulfill({response, headers:{...response.headers(), ...HTTP_SECURITY_HEADERS}});
  });
  const id='018f0f65-5c14-7d0e-8000-000000000088';
  await page.route('**/api/v1/attachments/*/content',route=>route.fulfill({contentType:'image/png',body:photo.buffer}));
  const sent:unknown[]=[];
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/v1/attachments',async route=>{
    await pending;
    await route.fulfill({status:201,json:api({attachmentId:id,clientAttachmentKey:'key',fileName:'breakfast.png',mediaType:'image/png',sizeBytes:70,uploadState:'stored',processingState:'not_requested'})});
  });
  await page.route('**/api/v1/conversations/current/messages',async route=>{
    const body=route.request().postDataJSON();
    sent.push(body);
    await route.fulfill({status:202,json:api({message:{id:'018f0f65-5c14-7d0e-8000-00000000000'+sent.length,originalText:body.text??null,attachmentIds:body.attachmentIds??[]},run:{id:'018f0f65-5c14-7d0e-8000-000000000012',status:'queued',processingVersion:'2'},supersededRunIds:[]})});
  });
  await page.goto('/');
  const pick=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'拍照'}).click();
  await (await pick).setFiles(photo);
  const send=page.getByRole('button',{name:'发送',exact:true});
  await expect(send).toBeEnabled({timeout:2000});
  await page.getByLabel('消息',{exact:true}).fill('今天的早餐');
  await send.click();
  await expect(page.getByLabel('消息',{exact:true})).toHaveValue('');
  await expect(page.locator('.message-row img')).toBeVisible();
  await expect.poll(()=>page.locator('.message-row img').evaluateAll(images=>images.some(el=>(el as HTMLImageElement).naturalWidth>0))).toBe(true);
  await expect(page.getByText('正在上传')).toBeVisible();
  await expect(page.getByRole('img',{name:'消息已保存'})).toHaveCount(0);
  await page.getByLabel('消息',{exact:true}).fill('牛奶只喝了一半');
  await send.click();
  await expect(page.getByText('等待前一条消息')).toBeVisible();
  expect(sent).toEqual([]);
  release();
  await expect.poll(()=>sent.length).toBe(2);
  expect(sent[0]).toMatchObject({text:'今天的早餐',attachmentIds:[id]});
  expect(sent[1]).toMatchObject({text:'牛奶只喝了一半'});
  expect(sent[1]).not.toHaveProperty('attachmentIds');
  await expect(page.getByRole('img',{name:'消息已保存'})).toHaveCount(2);
  await expect(page.locator('.message-row img')).toBeVisible();
});

test('uploaded attachment id is included when the message is submitted', async ({ page }) => {
  await mockSignedInChat(page);
  const attachmentId = '018f0f65-5c14-7d0e-8000-000000000010';
  await page.route('**/api/v1/attachments', route => route.fulfill({ status: 201, json: api({ attachmentId, clientAttachmentKey: 'upload-key', fileName: 'fictional-report.pdf', mediaType: 'application/pdf', sizeBytes: 9, uploadState: 'stored', processingState: 'not_requested' }) }));
  let submitted: unknown;
  await page.route('**/api/v1/conversations/current/messages', async route => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 202, json: api({ message: { id: '018f0f65-5c14-7d0e-8000-000000000011', originalText: null, attachmentIds: [attachmentId] }, run: { id: '018f0f65-5c14-7d0e-8000-000000000012', status: 'queued', processingVersion: '2' }, supersededRunIds: [] }) });
  });
  await page.goto('/');
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('dialog',{name:'家庭助手菜单'}).locator('input[accept="application/pdf"]').setInputFiles({ name: 'fictional-report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('fictional') });
  await expect(page.getByText('已准备好')).toBeVisible();
  await page.getByRole('button', { name: '发送' }).click();
  await expect.poll(() => submitted).toMatchObject({ attachmentIds: [attachmentId] });
});

// Historical cards may still be present in a response. Current chat sends the
// user's own words; only the server can interpret them and execute an action.
async function submitFollowUp(page: Page, text: string) {
  const submissions: unknown[] = [];
  await page.route('**/api/v1/conversations/current/messages', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    submissions.push(route.request().postDataJSON());
    await route.fulfill({status:202,json:api({
      message:{id:'018f0f65-5c14-7d0e-8000-000000000060',originalText:text,attachmentIds:[]},
      run:{id:'018f0f65-5c14-7d0e-8000-000000000061',status:'queued',processingVersion:'2'},
      supersededRunIds:[],
    })});
  });
  await page.getByRole('textbox',{name:'消息',exact:true}).fill(text);
  await page.getByRole('button',{name:'发送'}).click();
  await expect(page.locator('.message-row').filter({hasText:text}).getByRole('img',{name:'消息已保存'})).toBeVisible();
  expect(submissions).toEqual([{schemaVersion:1,clientMessageKey:expect.any(String),text}]);
}

test('a historical pending item is handled by explicit chat reply, without a confirmation card', async ({ page }) => {
  await mockSignedInChat(page);
  const confirmationId='018f0f65-5c14-7d0e-8000-000000000020';
  await page.route('**/api/v1/conversations/current/messages*', route => route.fulfill({json:api({items:[{id:'018f0f65-5c14-7d0e-8000-000000000021',sequenceNo:'1',role:'assistant',createdAt:'2026-09-20T00:00:00.000Z',content:{kind:'text',text:'请确认'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[{kind:'confirmation',confirmation:{id:confirmationId,entityVersion:'1',status:'pending',summary:'记录虚构事实',about:'王阿姨',editFields:[]}}]}],hasMore:false})}));
  let resolved=false;
  await page.route(`**/api/v1/confirmations/${confirmationId}/resolve`,async route=>{resolved=true;await route.fulfill({json:api({confirmationId,status:'confirmed',messageId:'018f0f65-5c14-7d0e-8000-000000000022',receipt:{}})});});
  await page.goto('/');
  await expect(page.getByText('请确认',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'确认记录'})).toHaveCount(0);
  await submitFollowUp(page,'确认刚才那一项。');
  expect(resolved).toBe(false);
});

test('menu restores focus, broken avatars fall back, and attachment and microphone failures stay operable',async({page,context})=>{
  await mockSignedInChat(page);
  await page.route('**/api/v1/ui-preferences',route=>route.fulfill({json:api({memberAvatar:{id:'018f0f65-5c14-7d0e-8000-000000000040',purpose:'member',contentUrl:'/broken-avatar.webp?v=1',version:1},assistantAvatar:null,fontScale:'system',version:1})}));
  await page.route('**/api/v1/conversations/current/messages*',route=>route.fulfill({json:api({items:[{id:'018f0f65-5c14-7d0e-8000-000000000041',sequenceNo:'1',role:'user',createdAt:'2026-09-20T00:00:00.000Z',content:{kind:'text',text:'头像回退测试'},attachments:[],deliveryState:'saved'}],hasMore:false})}));
  await context.grantPermissions([]);
  await page.goto('/');
  const menu=page.getByRole('button',{name:'打开菜单'});await menu.click();await expect(page.getByRole('dialog',{name:'家庭助手菜单'})).toBeVisible();await page.keyboard.press('Escape');await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole('button',{name:'修改头像'}).click();
  await expect(page.locator('.avatar').first().locator('span')).toHaveText('小');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button',{name:'添加附件'})).toHaveCount(0);
  await menu.click();
  const dialog=page.getByRole('dialog',{name:'家庭助手菜单'});
  for (const label of ['相册','文件','录音','历史对话']) await expect(dialog.getByRole('button',{name:label,exact:true})).toBeVisible();
  await expect(dialog.getByRole('button',{name:'拍照'})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'开始录音'}).click();await expect(page.getByRole('alert')).toContainText(/麦克风|录音/);
});

test('only completed replies expose TTS and historical memory corrections use chat',async({page})=>{
  await mockSignedInChat(page);const memoryId='018f0f65-5c14-7d0e-8000-000000000050';
  await page.route('**/api/v1/conversations/current/messages*',route=>route.fulfill({json:api({items:[
    {id:'018f0f65-5c14-7d0e-8000-000000000052',sequenceNo:'2',role:'assistant',createdAt:'2026-09-20T00:00:01.000Z',content:{kind:'text',text:'仍在整理'},attachments:[],deliveryState:'saved',assistantState:'streaming',cards:[]},
    {id:'018f0f65-5c14-7d0e-8000-000000000051',sequenceNo:'1',role:'assistant',createdAt:'2026-09-20T00:00:00.000Z',content:{kind:'text',text:'完整回复'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[{kind:'memory',memory:{id:memoryId,entityVersion:'1',status:'active',summary:'体重 70 kg',about:'小安'}}]},
  ],hasMore:false})}));
  const memoryCalls: string[] = [];
  await page.route(`**/api/v1/memories/${memoryId}`,async route=>{
    memoryCalls.push(route.request().method());
    await route.abort();
  });
  await page.goto('/');
  await expect(page.getByText('完整回复',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'播放回复'})).toHaveCount(1);
  await expect(page.getByRole('button',{name:'修改记忆'})).toHaveCount(0);
  await submitFollowUp(page,'刚才的体重报错了，请改成 69 公斤。');
  expect(memoryCalls).toEqual([]);
});

test('image history shows the original and caption after reload without exposing vision text',async({page},testInfo)=>{
 await page.setViewportSize({width:390,height:844});
 await mockSignedInChat(page);
 const attachment={id:'018f0f65-5c14-7d0e-8000-000000000099',entityVersion:'1',fileName:'meal.png',mediaType:'image/png',sizeBytes:100,uploadState:'stored',processingState:'completed',extractedText:'INTERNAL VISION DESCRIPTION'};
 await page.route('**/api/v1/conversations/current/messages*',route=>route.fulfill({json:api({items:[{id:'018f0f65-5c14-7d0e-8000-000000000031',sequenceNo:'1',role:'user',createdAt:'2026-12-08T03:43:00.000Z',content:{kind:'text',text:'午餐'},attachments:[attachment],deliveryState:'saved'}],hasMore:false})}));
 const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAoAAAAHgCAIAAAC6s0uzAAAHZElEQVR4nO3VQQ0AIBDAsFOLFrSgEhfsQZMK2G+zzwIAHpu8AAA+ZMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgMAFukfwCc3wPs8AAAAASUVORK5CYII=','base64');
 // The original opens in a popup. Its first navigation belongs to the browser context.
 await page.context().route('**/api/v1/attachments/*/content',route=>route.fulfill({contentType:'image/png',body:picture}));
 await page.goto('/');
 for(let i=0;i<2;i++){
  const image=page.getByAltText('meal.png');
  await expect(image).toBeVisible();
  await expect.poll(()=>image.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(640);
  await expect(page.getByText('午餐',{exact:true})).toBeVisible();
  await expect(page.getByText(/INTERNAL VISION/)).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if(i===0)await page.reload();
 }
 const popup=page.waitForEvent('popup');
 await page.getByRole('link',{name:'查看原图：meal.png'}).click();
 await expect(await popup).toHaveURL(/\/attachments\/.*\/content$/);
 await page.screenshot({path:testInfo.outputPath('image-message.png'),fullPage:true});
});

test('发送后上传失败，重试保留图文和下一条草稿',async({page})=>{
  await mockSignedInChat(page);
  let fail!:()=>void;
  const wait=new Promise<void>(resolve=>{fail=resolve;});
  const attachmentId='018f0f65-5c14-7d0e-8000-000000000088';
  let attempts=0;
  await page.route('**/api/v1/attachments',async route=>{
    if(++attempts===1){
      await wait;
      await route.abort('failed');
      return;
    }
    await route.fulfill({status:201,json:api({attachmentId,clientAttachmentKey:'key',fileName:'breakfast.png',mediaType:'image/png',sizeBytes:68,uploadState:'stored',processingState:'not_requested'})});
  });
  await page.route('**/api/v1/attachments/*/content',route=>route.fulfill({contentType:'image/png',body:photo.buffer}));
  const sent:unknown[]=[];
  await page.route('**/api/v1/conversations/current/messages', async route=>{
    sent.push(route.request().postDataJSON());
    await route.fulfill({status:202,json:api({
      message:{id:'018f0f65-5c14-7d0e-8000-000000000011',originalText:'早餐',attachmentIds:[attachmentId]},
      run:{id:'018f0f65-5c14-7d0e-8000-000000000012',status:'queued',processingVersion:'2'},supersededRunIds:[],
    })});
  });
  await page.goto('/');
  const input=page.getByLabel('消息',{exact:true});
  await input.fill('早餐');
  await page.locator('input[capture=environment]').setInputFiles(photo);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await input.fill('午餐草稿');
  fail();
  await expect(page.getByRole('alert')).toContainText('上传失败');
  await expect(page.locator('.message-row img')).toBeVisible();
  expect(sent).toEqual([]);
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.getByRole('img',{name:'消息已保存'})).toHaveCount(1);
  expect(sent).toEqual([expect.objectContaining({text:'早餐',attachmentIds:[attachmentId]})]);
  await expect(input).toHaveValue('午餐草稿');
  await expect(page.getByTestId('message-row-self')).toHaveCount(1);
  await expect(page.getByRole('link',{name:'查看原图：breakfast.png'})).toBeVisible();
});

test('Android jade theme works with the PWA security policy, login, chat and large text', async ({page},testInfo) => {
  const {readFile} = await import('node:fs/promises');
  const asset = (name: string) => readFile(new URL('../../android/assets/'+name,import.meta.url),'utf8');
  const script = '('+await asset('apply.js')+')('+JSON.stringify(await asset('jade.css'))+','+JSON.stringify(await asset('logo.svg'))+')';
  await page.setViewportSize({width:320,height:700});
  await page.route('http://127.0.0.1:4173/', async route => {
    const response = await route.fetch();
    await route.fulfill({response,headers:{...response.headers(),...HTTP_SECURITY_HEADERS}});
  });
  await page.goto('/');
  await expect(page.getByLabel('用户名')).toBeVisible();
  // Exercise origin rejection first. The only substitution for the local browser is the origin.
  expect(await page.evaluate(script)).toBe(false);
  await expect(page.getByRole('button',{name:'登录'})).toHaveCSS('background-color','rgb(40, 121, 107)');
  const local = script.replace('https://home.washing.space',new URL(page.url()).origin);
  expect(await page.evaluate(local)).toBe(true);
  await expect(page.locator('.brand-mark')).toHaveCSS('content',/blob:/);
  await expect(page.getByRole('button',{name:'登录'})).toHaveCSS('background-color','rgb(40, 121, 107)');
  await page.screenshot({path:testInfo.outputPath('jade-login.png')});
  await mockSignedInChat(page);
  const attachment={id:'018f0f65-5c14-7d0e-8000-000000000099',entityVersion:'1',fileName:'meal.png',
    mediaType:'image/png',sizeBytes:photo.buffer.length,uploadState:'stored',processingState:'completed'};
  await page.route('**/api/v1/attachments/*/content', route=>route.fulfill({contentType:photo.mimeType,body:photo.buffer}));
  await page.route('**/api/v1/ui-preferences',route=>route.fulfill({json:api({memberAvatar:null,assistantAvatar:null,fontScale:'extra_large',version:1})}));
  await page.route('**/api/v1/conversations/current/messages*',route=>route.fulfill({json:api({items:[
    { id:'018f0f65-5c14-7d0e-8000-000000000031',sequenceNo:'2',role:'assistant',createdAt:'2026-09-20T00:00:01.000Z',content:{kind:'text',text:'搭个**鸡蛋**，再加一小盘青菜。'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[] },
    { id:'018f0f65-5c14-7d0e-8000-000000000030',sequenceNo:'1',role:'user',createdAt:'2026-09-20T00:00:00.000Z',content:{kind:'text',text:'小米粥配点什么好？'},attachments:[attachment],deliveryState:'saved' },
  ],hasMore:false})}));
  await page.reload();
  await expect(page.locator('.message--assistant strong')).toHaveText('鸡蛋');
  await expect(page.locator('.message--user')).toHaveCSS('background-color','rgb(193, 234, 217)');
  await expect(page.locator('.message--assistant')).toHaveCSS('background-color','rgb(255, 255, 255)');
  expect(await page.evaluate(local)).toBe(true);
  expect(await page.evaluate(local)).toBe(true);
  await expect(page.locator('.message--user')).toHaveCSS('background-color','rgb(193, 234, 217)');
  await expect(page.locator('.message--assistant')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await expect(page.locator('html')).toHaveCSS('font-size','22.5px');
  await expect(page.locator('input[capture=environment]')).toHaveAttribute('accept','image/*');
  expect(await page.evaluate(()=>document.adoptedStyleSheets.length)).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({path:testInfo.outputPath('jade-chat.png')});
  await page.getByRole('button',{name:'打开菜单'}).click();
  for (const name of ['相册','文件','录音']) {
    await expect(page.getByRole('button',{name,exact:true})).toBeVisible();
  }
  await page.getByRole('button',{name:'历史对话'}).click();
  await page.route('**/api/v1/conversations/current/messages/context',route=>route.fulfill({json:api({
    items:[{id:'018f0f65-5c14-7d0e-8000-000000000031',sequenceNo:'2',role:'assistant',createdAt:'2026-09-20T00:00:01.000Z',
      content:{kind:'text',text:'搭个**鸡蛋**，再加一小盘青菜。'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[],favorite:true}],
    hasOlder:false,hasNewer:false})}));
  await page.locator('.history-jump').first().click();
  await expect(page.locator('[aria-current="location"] strong')).toHaveText('鸡蛋');
  await expect(page.getByRole('button',{name:'取消收藏'})).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading',{name:'历史对话'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
  await page.goBack();
  await expect(page.getByLabel('消息',{exact:true})).toBeVisible();
  const original = page.getByRole('link',{name:'查看原图：meal.png'});
  await original.evaluate(link=>link.addEventListener('click',e=>e.preventDefault(),{once:true}));
  await original.click();
  await expect(original).toHaveAttribute('target','_self');
  await page.getByLabel('消息',{exact:true}).fill('还没发');
  await page.context().setOffline(true);
  await expect(page.getByText('当前无法连接；已经保存的内容不会丢失。')).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByText('当前无法连接；已经保存的内容不会丢失。')).toHaveCount(0);
  await expect(page.getByLabel('消息',{exact:true})).toHaveValue('还没发');
});

const testRelease={version:'0.1.1',sizeBytes:33789,sha256:'a'.repeat(64)};
const apkPath='/downloads/family-assistant.apk';

async function openVersion(page:Page) {
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('button',{name:'版本信息'}).click();
}

test('版本信息可重试，网页点击下载 APK，返回菜单保留聊天草稿',async({page},testInfo)=>{
  await mockSignedInChat(page);
  await page.setViewportSize({width:390,height:760});
  let attempts=0;
  await page.route('**/downloads/android.json',route=>route.fulfill({
    json:++attempts===1?{version:'错误',url:'https://other.invalid'}:testRelease,
  }));
  await page.goto('/');
  const draft=page.getByLabel('消息',{exact:true});
  await draft.fill('没有发出的消息');
  await openVersion(page);
  const panel=page.getByRole('region',{name:'安卓安装包'});
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.getByRole('link')).toHaveCount(0);
  await panel.getByRole('button',{name:'重试'}).click();
  await expect(panel.getByText('安卓版 0.1.1 · 33 KB')).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('version.png')});
  const link=panel.getByRole('link',{name:'下载 APK'});
  await expect(link).toHaveAttribute('href',apkPath);
  await expect(link).toHaveAttribute('download','family-assistant.apk');
  // A release build includes the signed APK. Check the actual browser download byte for byte.
  const {existsSync}=await import('node:fs');
  const staged=new URL('../public'+apkPath,import.meta.url);
  if(existsSync(staged)) {
    const file=page.waitForEvent('download');
    await link.click();
    const download=await file;
    expect(download.suggestedFilename()).toBe('family-assistant.apk');
    const {readFile}=await import('node:fs/promises');
    expect((await readFile(await download.path())).equals(await readFile(staged))).toBe(true);
  }
  await page.getByRole('button',{name:'返回菜单'}).click();
  await page.getByRole('button',{name:'关闭菜单'}).click();
  await expect(draft).toHaveValue('没有发出的消息');
});

for(const version of ['0.1.0','0.1.1']) test('Android '+version+' 的安装包入口与离线恢复',async({page},testInfo)=>{
  await mockSignedInChat(page);
  await page.setViewportSize({width:320,height:640});
  await page.route('**/api/v1/ui-preferences',route=>route.fulfill({json:api({memberAvatar:null,assistantAvatar:null,fontScale:'extra_large',version:1})}));
  await page.route('**/downloads/android.json',route=>route.fulfill({json:testRelease}));
  await page.goto('/');
  await expect(page.getByLabel('消息',{exact:true})).toBeVisible();
  const {readFile}=await import('node:fs/promises');
  const asset=(name:string)=>readFile(new URL('../../android/assets/'+name,import.meta.url),'utf8');
  const args=[await asset('jade.css'),await asset('logo.svg')];
  if(version!=='0.1.0') args.push(version);
  const script=(await asset('apply.js')).replace('https://home.washing.space',new URL(page.url()).origin);
  expect(await page.evaluate('('+script+')(...'+JSON.stringify(args)+')')).toBe(true);
  await openVersion(page);
  const panel=page.getByRole('region',{name:'安卓安装包'});
  await expect(panel.getByText('当前版本 '+version)).toBeVisible();
  await expect(panel.getByText('适用于 Android 10 及以上')).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('android-version.png')});
  expect(await panel.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  if(version==='0.1.0') {
    await expect(panel.getByRole('link')).toHaveCount(0);
    await expect(panel.getByText(/首次升级请复制链接/)).toBeVisible();
    await page.context().grantPermissions(['clipboard-write','clipboard-read']);
    await panel.getByRole('button',{name:'复制下载链接'}).click();
    await expect(panel.getByRole('status')).toHaveText('链接已复制');
    expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(new URL(apkPath,page.url()).href);
  } else {
    await expect(panel.getByRole('link')).toHaveAttribute('href',apkPath);
    await expect(panel.getByRole('link')).not.toHaveAttribute('download');
    await expect(panel.getByText(/已是最新版/)).toBeVisible();
  }
  await page.context().setOffline(true);
  await expect(panel.getByText(/网络已断开/)).toBeVisible();
  await expect(panel.getByRole('link')).toHaveCount(0);
  await page.context().setOffline(false);
  await expect(panel.getByText('适用于 Android 10 及以上')).toBeVisible();
});
