import { expect, test } from '@playwright/test';
test('unauthenticated shell renders the username-only login without browser errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '登录家庭助手' })).toBeVisible();
  await expect(page.getByLabel('用户名')).toHaveAttribute('autocomplete','username');
  await expect(page.getByLabel('密码')).toHaveCount(0);
  await page.goto('/missing');
  await expect(page.getByRole('heading', { name: '页面不存在' })).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe('installed PWA artwork', () => {
  test.use({serviceWorkers:'allow'});
  test('updates the old launcher cache and retains unrelated data',async({page})=>{
    await page.route('**/cache-setup',route=>route.fulfill({contentType:'text/html',body:'<title>Fixture</title>'}));
    await page.goto('/cache-setup');
    await page.evaluate(async()=>{
      const old = await caches.open('home-health-shell-v1');
      await old.put('/icons/app-icon.svg',new Response('old'));
      await caches.open('unrelated');
    });
    await page.goto('/');
    const state = await page.evaluate(async()=>{
      await navigator.serviceWorker.ready;
      if(!navigator.serviceWorker.controller) {
        await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
      }
      const manifest = await (await caches.match('/manifest.webmanifest'))?.json() as {icons:{src:string}[]};
      const artwork = await caches.match('/icons/app-icon.svg');
      return {
        keys:await caches.keys(),
        svg:await artwork?.text(),
        cached:await Promise.all(manifest.icons.map(async icon=>!!(await caches.match(icon.src)))),
      };
    });
    expect(state.keys).not.toContain('home-health-shell-v1');
    expect(state.keys).toContain('unrelated');
    expect(state.svg).toContain('#347D74');
    expect(state.cached.length).toBeGreaterThan(1);
    expect(state.cached.every(Boolean)).toBe(true);
  });
});
