import { expect, test } from '@playwright/test';
test('unauthenticated shell renders the invitation entry without browser errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '家庭健康助理' })).toBeVisible();
  await expect(page.getByLabel('邀请链接')).toBeVisible();
  await page.goto('/missing');
  await expect(page.getByRole('heading', { name: '页面不存在' })).toBeVisible();
  expect(errors).toEqual([]);
});
