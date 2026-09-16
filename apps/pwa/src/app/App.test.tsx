// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test } from 'vitest';
import { App } from './App';
afterEach(cleanup);
test('home route renders the empty application shell', () => {
  render(<MemoryRouter><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: '家庭健康助理' })).toBeDefined();
  expect(screen.queryByRole('textbox')).toBeNull();
});
test('unknown routes render a plain not-found page', () => {
  render(<MemoryRouter initialEntries={['/missing']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: '页面不存在' })).toBeDefined();
});
