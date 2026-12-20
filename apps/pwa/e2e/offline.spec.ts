import { expect, test } from '@playwright/test';

test('offline input is retained and clearly marked as unsent', async ({ page, context }) => {
  const api = (data: unknown) => ({ ok: true, data, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' });
  await page.route('**/api/v1/session', route => route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken: 'fictional-csrf-token-with-at-least-thirty-two-characters' }) }));
  await page.goto('/');
  await expect(page.getByLabel('消息')).toBeVisible();
  await page.getByRole('button',{name:'打开菜单'}).click();
  await expect(page.getByText('小安')).toBeVisible();
  await page.keyboard.press('Escape');
  await context.setOffline(true);
  await expect(page.getByText('当前无法连接；已经保存的内容不会丢失。')).toBeVisible();
  await page.getByLabel('消息').fill('网络恢复后再发送');
  await page.getByRole('button', { name: '发送' }).click();

  await expect(page.getByText('这条消息尚未保存，请恢复网络后重试。')).toBeVisible();
  await expect(page.getByRole('textbox',{name:'消息',exact:true})).toHaveValue('网络恢复后再发送');
});
