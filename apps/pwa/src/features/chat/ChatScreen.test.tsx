// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ChatScreen } from './ChatScreen';

afterEach(cleanup);

test('uses fixed left and right avatar columns while retaining sender names and image fallback text', () => {
  render(<ChatScreen messages={[{ id: 'assistant', role: 'assistant', text: '你好', delivery: 'saved', assistantState: 'complete' }, { id: 'self', role: 'user', text: '收到', delivery: 'saved' }]} memberName="王阿姨" memberAvatarUrl="/broken-member.webp" assistantAvatarUrl="/broken-assistant.webp" />);
  const assistant = screen.getByTestId('message-row-assistant'), self = screen.getByTestId('message-row-self');
  expect(assistant.getAttribute('data-avatar-column')).toBe('left');
  expect(self.getAttribute('data-avatar-column')).toBe('right');
  expect(screen.getByText('家庭助手')).toBeDefined();
  expect(screen.queryByText('王阿姨')).toBeNull();
  fireEvent.error(screen.getByAltText('家庭助手头像'));
  fireEvent.error(screen.getByAltText('王阿姨头像'));
  expect(screen.getByText('家')).toBeDefined();
  expect(screen.getByText('王')).toBeDefined();
});

test('superseded reply remains available in a collapsed, inert bubble', () => {
  render(<ChatScreen messages={[{ id: 'old-reply', role: 'assistant', text: '这是已显示的一段旧回复。', assistantState: 'superseded', delivery: 'saved', tts: { status: 'ready' }, confirmation: { id: 'confirmation-1', summary: '记录血压 140/90', about: '王阿姨', modifyDraft:'请修改待确认记录“记录血压 140/90”：“”', status: 'pending' } }]} />);
  expect(screen.getByText('已停止，正在根据你的新消息重新处理')).toBeDefined();
  expect(screen.queryByRole('button', { name: '播放回复' })).toBeNull();
  expect(screen.queryByRole('button', { name: '确认记录' })).toBeNull();
  expect(screen.getByRole('button', { name: '展开旧回复' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '展开旧回复' }));
  expect(screen.getByText('这是已显示的一段旧回复。')).toBeDefined();
});

test('failed attachment gives a clear reason and preserves retry and remove choices', () => {
  const onRetryAttachment = vi.fn();
  const onRemoveAttachment = vi.fn();
  const file=new File(['synthetic oversized content'],'检查报告.pdf',{type:'application/pdf'});
  render(<ChatScreen messages={[]} attachments={[{ id: 'bad-pdf', fileName: '检查报告.pdf', file, state: 'failed', error: '文件过大，单个文件最大支持 25 MiB。' }]} actions={{ onRetryAttachment, onRemoveAttachment }} />);
  expect(screen.getByText('文件过大，单个文件最大支持 25 MiB。')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '重试检查报告.pdf' }));
  fireEvent.click(screen.getByRole('button', { name: '移除检查报告.pdf' }));
  expect(onRetryAttachment).toHaveBeenCalledWith('bad-pdf');
  expect(onRemoveAttachment).toHaveBeenCalledWith('bad-pdf');
});

test('pending confirmation names the candidate and removes decisions after a result', () => {
  const onConfirm = vi.fn();
  const { rerender } = render(<ChatScreen messages={[{ id: 'reply', role: 'assistant', text: '请确认。', delivery: 'saved', assistantState: 'complete', confirmation: { id: 'c1', summary: '记录对青霉素过敏', about: '王阿姨', modifyDraft:'请修改待确认记录“记录对青霉素过敏”：“”', status: 'pending' } }]} actions={{ onConfirm }} />);
  fireEvent.click(screen.getByRole('button', { name: '确认记录' }));
  expect(onConfirm).toHaveBeenCalledWith('c1', 'approve');
  rerender(<ChatScreen messages={[{ id: 'reply', role: 'assistant', text: '请确认。', delivery: 'saved', assistantState: 'complete', confirmation: { id: 'c1', summary: '记录对青霉素过敏', about: '王阿姨', modifyDraft:'请修改待确认记录“记录对青霉素过敏”：“”', status: 'approved' } }]} />);
  expect(screen.getByText('已确认')).toBeDefined();
  expect(screen.queryByRole('button')).toBeNull();
});

test('scrolls to the newest message after the user sends', () => {
  const scrollIntoView=vi.fn();
  Element.prototype.scrollIntoView=scrollIntoView;
  const {rerender}=render(<ChatScreen messages={[]}/>);
  rerender(<ChatScreen messages={[{id:'new-user-message',role:'user',text:'刚发送的内容',delivery:'transient'}]}/>);
  expect(scrollIntoView).toHaveBeenCalledWith({block:'end',behavior:'auto'});
});

test('scrolls to the newest assistant reply even when the user previously scrolled up', () => {
  const scrollIntoView=vi.fn();
  Element.prototype.scrollIntoView=scrollIntoView;
  Object.defineProperty(window,'scrollY',{value:0,configurable:true});
  const {rerender}=render(<ChatScreen messages={[{id:'user-message',role:'user',text:'问题',delivery:'saved'}]}/>);
  scrollIntoView.mockClear();
  rerender(<ChatScreen messages={[{id:'user-message',role:'user',text:'问题',delivery:'saved'},{id:'assistant-message',role:'assistant',text:'回复',delivery:'saved',assistantState:'complete'}]}/>);
  expect(scrollIntoView).toHaveBeenCalledWith({block:'end',behavior:'smooth'});
});
