import { expect, test, type Page } from '@playwright/test';

const api = (data: unknown) => ({ ok: true, data, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' });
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

test('320px extra-large chat never lets bubbles cross avatar columns or create horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await mockSignedInChat(page);
  await page.route('**/api/v1/ui-preferences', route => route.fulfill({ json: api({ memberAvatar: null, assistantAvatar: null, fontScale: 'extra_large', version: 1 }) }));
  await page.route('**/api/v1/conversations/current/messages*', route => route.fulfill({ json: api({ items: [
    { id: '018f0f65-5c14-7d0e-8000-000000000031', sequenceNo: '2', role: 'user', createdAt: '2026-09-20T00:00:01.000Z', content: { kind: 'text', text: '用户超长内容'.repeat(20) }, attachments: [], deliveryState: 'saved' },
    { id: '018f0f65-5c14-7d0e-8000-000000000030', sequenceNo: '1', role: 'assistant', createdAt: '2026-09-20T00:00:00.000Z', content: { kind: 'text', text: '助手超长内容'.repeat(20) }, attachments: [], deliveryState: 'saved', assistantState: 'complete', cards: [] },
  ], hasMore: false }) }));
  await page.goto('/');
  await expect(page.locator('.message-row')).toHaveCount(2);
  const layout = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, rows: [...document.querySelectorAll('.message-row')].map(row => { const avatar=row.querySelector('.avatar')!.getBoundingClientRect(), bubble=row.querySelector('.message')!.getBoundingClientRect(), own=row.classList.contains('message-row--own'); return own ? bubble.right <= avatar.left : bubble.left >= avatar.right; }) }));
  expect(layout.overflow).toBe(0);
  expect(layout.rows).toEqual([true, true]);
});

test('a failed attachment upload stays visible with a retryable error', async ({ page }) => {
  await mockSignedInChat(page);
  let attempts = 0;
  await page.route('**/api/v1/attachments', route => { attempts += 1; return route.fulfill({ status: 413, json: { ok: false, error: { code: 'ATTACHMENT_TOO_LARGE', message: '文件太大', retryable: false }, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' } }); });
  await page.goto('/');

  await page.getByLabel('添加附件').setInputFiles({ name: 'fictional-report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('fictional') });
  await expect(page.getByText('fictional-report.pdf', { exact: true })).toBeVisible();
  await expect(page.getByText('上传失败')).toBeVisible();
  await expect(page.getByRole('button', { name: '重试fictional-report.pdf' })).toBeVisible();
  await page.getByRole('button', { name: '重试fictional-report.pdf' }).click();
  await expect.poll(() => attempts).toBe(2);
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
  await page.getByLabel('添加附件').setInputFiles({ name: 'fictional-report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('fictional') });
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
