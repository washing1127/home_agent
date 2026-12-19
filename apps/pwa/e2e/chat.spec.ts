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

test('member can log in with password and send a text message', async ({ page }) => {
  let authenticated = false;
  await mockSignedInChat(page);
  await page.route('**/api/v1/session', route => authenticated ? route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken }) }) : route.fulfill({ status: 401, json: { ok: false, error: { code: 'AUTH_SESSION_INVALID', message: '登录已失效', retryable: false }, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' } }));
  await page.route('**/api/v1/auth/login', route => { authenticated = true; return route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken }) }); });

  await page.goto('/');
  await page.getByLabel('用户名').fill('alice');
  await page.getByLabel('密码').fill('fictional-password');
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByRole('heading', { name: '家庭助手' })).toBeVisible();

  await page.route('**/api/v1/conversations/current/messages', route => route.fulfill({ status: 202, json: api({ message: { id: '018f0f65-5c14-7d0e-8000-000000000002', originalText: '今天感觉不错', attachmentIds: [] }, run: { id: '018f0f65-5c14-7d0e-8000-000000000003', status: 'queued', processingVersion: '1' }, supersededRunIds: [] }) }));
  await page.getByLabel('消息').fill('今天感觉不错');
  await page.getByRole('button', { name: '发送' }).click();

  await expect(page.getByText('今天感觉不错')).toBeVisible();
  await expect(page.getByText('已保存')).toBeVisible();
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

  await page.getByRole('button',{name:'添加附件'}).click();
  await page.getByRole('dialog',{name:'添加附件'}).locator('input[accept="application/pdf"]').setInputFiles({ name: 'fictional-report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('fictional') });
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
  await page.getByLabel('消息',{exact:true}).fill('牛奶只喝了一半');
  await send.click();
  await expect(page.getByText('等待前一条消息')).toBeVisible();
  expect(sent).toEqual([]);
  release();
  await expect.poll(()=>sent.length).toBe(2);
  expect(sent[0]).toMatchObject({text:'今天的早餐',attachmentIds:[id]});
  expect(sent[1]).toMatchObject({text:'牛奶只喝了一半'});
  expect(sent[1]).not.toHaveProperty('attachmentIds');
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
  await page.getByRole('button',{name:'添加附件'}).click();
  await page.getByRole('dialog',{name:'添加附件'}).locator('input[accept="application/pdf"]').setInputFiles({ name: 'fictional-report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('fictional') });
  await expect(page.getByText('已准备好')).toBeVisible();
  await page.getByRole('button', { name: '发送' }).click();
  await expect.poll(() => submitted).toMatchObject({ attachmentIds: [attachmentId] });
});

test('pending confirmation can be approved through the server route', async ({ page }) => {
  await mockSignedInChat(page);
  const confirmationId='018f0f65-5c14-7d0e-8000-000000000020';
  await page.route('**/api/v1/conversations/current/messages*', route => route.fulfill({json:api({items:[{id:'018f0f65-5c14-7d0e-8000-000000000021',sequenceNo:'1',role:'assistant',createdAt:'2026-09-20T00:00:00.000Z',content:{kind:'text',text:'请确认'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[{kind:'confirmation',confirmation:{id:confirmationId,entityVersion:'1',status:'pending',prompt:'记录虚构事实'}}]}],hasMore:false})}));
  let resolved=false;
  await page.route(`**/api/v1/confirmations/${confirmationId}/resolve`,async route=>{resolved=true;await route.fulfill({json:api({confirmationId,status:'confirmed',messageId:'018f0f65-5c14-7d0e-8000-000000000022',receipt:{}})});});
  await page.goto('/');
  await page.getByRole('button',{name:'确认记录'}).click();
  await expect.poll(()=>resolved).toBe(true);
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
  await page.getByRole('button',{name:'添加附件'}).click();await expect(page.getByRole('dialog',{name:'添加附件'})).toBeVisible();for(const label of ['拍照','从相册选择','选择 PDF','选择音频'])await expect(page.getByRole('dialog',{name:'添加附件'}).getByRole('button',{name:label})).toBeVisible();await page.getByRole('button',{name:'取消'}).click();
  await page.getByRole('button',{name:'开始录音'}).click();await expect(page.getByRole('alert')).toContainText(/麦克风|录音/);
});

test('completed replies expose tts and memory editing without enabling controls on streaming replies',async({page})=>{
  await mockSignedInChat(page);const memoryId='018f0f65-5c14-7d0e-8000-000000000050';
  await page.route('**/api/v1/conversations/current/messages*',route=>route.fulfill({json:api({items:[
    {id:'018f0f65-5c14-7d0e-8000-000000000052',sequenceNo:'2',role:'assistant',createdAt:'2026-09-20T00:00:01.000Z',content:{kind:'text',text:'仍在整理'},attachments:[],deliveryState:'saved',assistantState:'streaming',cards:[]},
    {id:'018f0f65-5c14-7d0e-8000-000000000051',sequenceNo:'1',role:'assistant',createdAt:'2026-09-20T00:00:00.000Z',content:{kind:'text',text:'完整回复'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[{kind:'memory',memory:{id:memoryId,entityVersion:'1',status:'active',summary:'体重 70 kg',about:'小安'}}]},
  ],hasMore:false})}));
  await page.route(`**/api/v1/memories/${memoryId}`,route=>route.fulfill({json:api({id:memoryId,status:'active',version:1,summary:'体重 70 kg',editMode:'fields',fields:[{key:'value',label:'数值',kind:'number',value:'70'},{key:'unit',label:'单位',kind:'unit',value:'kg'}]})}));
  await page.goto('/');await expect(page.getByRole('button',{name:'播放回复'})).toHaveCount(1);await page.getByRole('button',{name:'修改记忆'}).click();await expect(page.getByRole('dialog',{name:'修改记忆'})).toBeVisible();await expect(page.getByLabel('数值')).toHaveValue('70');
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
  await expect(page.getByText('已保存')).toHaveCount(1);
  expect(sent).toEqual([expect.objectContaining({text:'早餐',attachmentIds:[attachmentId]})]);
  await expect(input).toHaveValue('午餐草稿');
  await expect(page.locator('.message-row')).toHaveCount(1);
});
