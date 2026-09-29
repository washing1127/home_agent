import { expect, test } from '@playwright/test';

test('offline input is retained and clearly marked as unsent', async ({ page, context }) => {
  const api = (data: unknown) => ({ ok: true, data, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' });
  await page.route('**/api/v1/session', route => route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken: 'fictional-csrf-token-with-at-least-thirty-two-characters' }) }));
  await page.goto('/');
  await expect(page.getByLabel('消息')).toBeVisible();
  await expect(page.getByText('小安')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('当前离线，消息尚未发送').first()).toBeVisible();
  await page.getByLabel('消息').fill('网络恢复后再发送');
  await page.getByRole('button', { name: '发送' }).click();

  await expect(page.getByText('当前离线，消息尚未发送').first()).toBeVisible();
  await expect(page.getByLabel('消息')).toHaveValue('网络恢复后再发送');
});
