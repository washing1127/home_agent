import { expect, test } from '@playwright/test';

test('chat controls remain usable with reduced motion and touch targets', async ({ page }) => {
  const api = (data: unknown) => ({ ok: true, data, requestId: 'request-1', serverTime: '2026-09-20T00:00:00.000Z' });
  await page.route('**/api/v1/session', route => route.fulfill({ json: api({ memberName: '小安', deviceName: '测试手机', timezone: 'Asia/Shanghai', features: ['chat'], csrfToken: 'fictional-csrf-token-with-at-least-thirty-two-characters' }) }));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');

  const send = page.getByRole('button', { name: '发送' });
  await expect(send).toBeVisible();
  const box = await send.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole('status', { name: '' }).filter({ hasText: /连接|离线|登录已失效/ })).toBeVisible();
  await expect(send).toHaveCSS('animation-duration', '1e-05s');
  const bottomPadding=await page.locator('.chat-composer').evaluate(element=>Number.parseFloat(getComputedStyle(element).paddingBottom));expect(bottomPadding).toBeGreaterThanOrEqual(12);
  const controls=page.locator('.composer-actions button');
  for(let index=0;index<await controls.count();index++){const target=await controls.nth(index).boundingBox();expect(target?.width).toBeGreaterThanOrEqual(44);expect(target?.height).toBeGreaterThanOrEqual(44);}
});
