import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('shows a visible loading shell before JavaScript finishes starting', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

  expect(html).toContain('role="status"');
  expect(html).toContain('正在打开家庭健康助理');
});
