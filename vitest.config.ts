import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['apps/**/*.test.{ts,tsx}', 'packages/**/*.test.ts'],
    exclude: ['apps/server/test/integration/**', '**/node_modules/**'],
    maxWorkers: 4,
    environment: 'node',
    coverage: { provider: 'v8', reporter: ['text', 'html', 'lcov'], include: ['apps/server/src/**/*.ts', 'apps/pwa/src/app/**/*.tsx', 'packages/**/src/**/*.ts'], exclude: ['**/entrypoints/**', 'packages/**/src/index.ts'] },
  },
});
