import { expect, test } from '@playwright/test';
test('unauthenticated shell renders the password login without browser errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '登录家庭健康助理' })).toBeVisible();
  await expect(page.getByLabel('用户名')).toHaveAttribute('autocomplete','username');
  await expect(page.getByLabel('密码')).toHaveAttribute('autocomplete','current-password');
  await page.goto('/missing');
  await expect(page.getByRole('heading', { name: '页面不存在' })).toBeVisible();
  expect(errors).toEqual([]);
});
