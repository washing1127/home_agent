import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('keeps the identity, connection state, and primary actions visible while chat scrolls', () => {
  const css = readFileSync(new URL('./app.css', import.meta.url), 'utf8');
  const headerRule = css.match(/\.app-header\s*\{([^}]*)\}/)?.[1] ?? '';

  expect(headerRule).toMatch(/position:\s*sticky/);
  expect(headerRule).toMatch(/top:\s*0/);
  expect(headerRule).toMatch(/z-index:\s*[1-9][0-9]*/);
  expect(headerRule).toMatch(/background:\s*#f5f7f4/);
});
