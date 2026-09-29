import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

test('v1 service worker has no browser notification event path',async()=>{
  const source=await readFile(new URL('./service-worker.ts',import.meta.url),'utf8');
  expect(source).not.toContain("addEventListener('push'");
  expect(source).not.toContain("addEventListener('notificationclick'");
  expect(source).not.toContain('showNotification(');
});
