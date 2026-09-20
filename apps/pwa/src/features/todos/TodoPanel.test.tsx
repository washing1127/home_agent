// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { TodoPanel } from './TodoPanel';

afterEach(cleanup);

test('today todos expose clear complete and snooze actions with accessible names', () => {
  const onTodoAction = vi.fn();
  render(<TodoPanel todos={[{ id: 'reminder-1', title: '测量血压', timing: '已逾期 20 分钟', state: 'overdue' }]} onTodoAction={onTodoAction} />);
  expect(screen.getByRole('heading', { name: '今日待办' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '完成测量血压' }));
  fireEvent.click(screen.getByRole('button', { name: '稍后提醒测量血压' }));
  expect(onTodoAction).toHaveBeenNthCalledWith(1, 'reminder-1', 'complete');
  expect(onTodoAction).toHaveBeenNthCalledWith(2, 'reminder-1', 'snooze');
});
