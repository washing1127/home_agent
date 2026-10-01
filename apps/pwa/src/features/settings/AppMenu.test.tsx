// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AppMenu } from './AppMenu';

afterEach(cleanup);

test('shows only approved settings, closes with Escape and returns focus to its trigger', () => {
  render(<AppMenu fontScale="system" onFontScaleChange={vi.fn()} onAvatarChange={vi.fn()} onLogout={vi.fn()} />);
  const trigger = screen.getByRole('button', { name: '打开菜单' });
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: '家庭助手菜单' })).toBeDefined();
  expect(screen.getByRole('button', { name: '调整字体大小' })).toBeDefined();
  expect(screen.getByRole('button', { name: '修改头像' })).toBeDefined();
  expect(screen.getByRole('button', { name: '记忆管理' })).toBeDefined();
  expect(screen.getByRole('button', { name: '退出登录' })).toBeDefined();
  expect(screen.queryByText(/模型|提示词|开发/)).toBeNull();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
