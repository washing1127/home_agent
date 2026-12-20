import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('keeps the identity, connection state, and primary actions visible while chat scrolls', () => {
  const css = readFileSync(new URL('./app.css', import.meta.url), 'utf8');
  const headerRule = css.match(/\.app-header\s*\{([^}]*)\}/)?.[1] ?? '';

  expect(headerRule).toMatch(/position:\s*sticky/);
  expect(headerRule).toMatch(/top:\s*0/);
  expect(headerRule).toMatch(/z-index:\s*[1-9][0-9]*/);
  expect(headerRule).toMatch(/background:\s*var\(--color-canvas\)/);
});

test('defines the warm family assistant design tokens and mobile-safe controls', () => {
  const tokens = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');

  expect(tokens).toMatch(/--color-brand-start:\s*#f07a4e/i);
  expect(tokens).toMatch(/--color-brand-end:\s*#d45634/i);
  expect(tokens).toMatch(/--color-canvas:\s*#fff8f2/i);
  expect(tokens).toMatch(/--color-canvas:\s*#fff3ef/i);
  expect(tokens).toMatch(/--color-bubble:\s*#ffdfc1/i);
  expect(tokens).toMatch(/--color-online:\s*#[0-9a-f]{6}/i);
  expect(tokens).toMatch(/--color-offline:\s*#[0-9a-f]{6}/i);
  expect(tokens).toMatch(/--color-reconnecting:\s*#[0-9a-f]{6}/i);
  expect(tokens).toMatch(/--font-scale-system:/);
  expect(tokens).toMatch(/--font-scale-standard:/);
  expect(tokens).toMatch(/--font-scale-large:/);
  expect(tokens).toMatch(/--font-scale-extra-large:/);
  expect(tokens).toMatch(/--touch-target:\s*44px/);
  expect(tokens).toMatch(/--safe-area-top:\s*env\(safe-area-inset-top/);
  expect(tokens).toMatch(/--safe-area-bottom:\s*env\(safe-area-inset-bottom/);
  expect(tokens).toMatch(/--avatar-size:/);
  expect(tokens).toMatch(/--space-/);
  expect(tokens).toMatch(/--radius-/);
});
