import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './apps/pwa/e2e',
  snapshotPathTemplate:'{testDir}/__screenshots__/{arg}{ext}',
  expect:{toHaveScreenshot:{animations:'disabled',maxDiffPixelRatio:0.01}},
  use: { baseURL: 'http://127.0.0.1:4173', browserName: 'chromium', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' },
  webServer: { command: 'pnpm --filter @home-health/pwa build && pnpm --filter @home-health/pwa preview --port 4173 --strictPort', url: 'http://127.0.0.1:4173', reuseExistingServer: false },
});
