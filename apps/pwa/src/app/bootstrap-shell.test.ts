import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('shows a visible loading shell before JavaScript finishes starting', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

  expect(html).toContain('role="status"');
  expect(html).toContain('正在打开家庭助手');
});

test('web login and launcher use the approved Android P artwork', () => {
  const read = (path:string) => readFileSync(new URL(path,import.meta.url),'utf8');
  expect(read('../../public/icons/app-icon.svg')).toEqual(read('../../../android/assets/logo.svg'));
  expect(JSON.parse(read('../../public/manifest.webmanifest'))).toMatchObject({
    name: '家庭助手', theme_color: '#28796b', background_color: '#e4f4ec',
  });
  const html = read('../../index.html');
  expect(html).toContain('<title>家庭助手</title>');
  expect(html).toContain('name="theme-color" content="#28796b"');
  expect(html).toContain('rel="icon"');
});
