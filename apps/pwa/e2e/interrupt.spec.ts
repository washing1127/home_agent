import { expect, test } from '@playwright/test';

const api = (data: unknown) => ({ ok: true, data, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' });
const csrfToken = 'fictional-csrf-token-with-at-least-thirty-two-characters';

test('a superseded reply is visibly de-emphasized and has no actions', async ({ page }) => {
  await page.route('**/api/v1/session', route => route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken }) }));
  await page.route('**/api/v1/conversations/current', route => route.fulfill({ json: api({ id: '018f0f65-5c14-7d0e-8000-000000000001', latestSequenceNo: '2', processingVersion: '2', eventWatermark: '7' }) }));
  await page.route('**/api/v1/conversations/current/messages*', route => route.fulfill({ json: api({ items: [
    { id: '018f0f65-5c14-7d0e-8000-000000000002', sequenceNo: '1', role: 'assistant', createdAt: '2026-09-20T00:00:00.000Z', content: { kind: 'text', text: '旧回复片段' }, attachments: [], deliveryState: 'saved', assistantState: 'superseded' },
    { id: '018f0f65-5c14-7d0e-8000-000000000003', sequenceNo: '2', role: 'user', createdAt: '2026-09-20T00:00:01.000Z', content: { kind: 'text', text: '补充说明' }, attachments: [], deliveryState: 'saved' }
  ], hasMore: false }) }));
  await page.route('**/api/v1/conversations/current/state', route => route.fulfill({ json: api({ conversation: { id: '018f0f65-5c14-7d0e-8000-000000000001', latestSequenceNo: '2', processingVersion: '2', eventWatermark: '7' }, activeRuns: [], attachments: [], confirmations: [] }) }));
  await page.route('**/api/v1/events*', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' }));

  await page.goto('/');
  await expect(page.getByRole('article', { name: '旧回复' })).toBeVisible();
  await expect(page.getByText('已停止，正在根据你的新消息重新处理')).toBeVisible();
  await expect(page.getByRole('button', { name: '朗读旧回复片段' })).toHaveCount(0);
});
