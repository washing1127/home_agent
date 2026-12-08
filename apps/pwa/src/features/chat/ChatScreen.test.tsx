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
  expect(screen.queryByText('家庭助手')).toBeNull();
  expect(screen.queryByText('王阿姨')).toBeNull();
  fireEvent.error(screen.getByAltText('家庭助手头像'));
  fireEvent.error(screen.getByAltText('王阿姨头像'));
  expect(screen.getByText('家')).toBeDefined();
  expect(screen.getByText('王')).toBeDefined();
});

test('saved messages use a compact accessible icon rather than a visible status line', () => {
  render(<ChatScreen messages={[{id:'one',role:'user',text:'测试消息',delivery:'saved'}]}/>);
  expect(screen.queryByText('已保存')).toBeNull();
  expect(screen.getByRole('img',{name:'消息已保存'})).toBeDefined();
});

test('system coverage notice is collapsed but can be read without losing the answer', () => {
  const warning='资料提示：部分历史资料未纳入本次分析，结论可能不完整；可缩小问题范围后再问。';
  render(<ChatScreen messages={[{id:'one',role:'assistant',text:`正常回复。\n\n${warning}`,delivery:'saved',assistantState:'complete'}]}/>);
  expect(screen.getByText('正常回复。')).toBeDefined();
  expect(screen.queryByText(warning)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'查看资料范围提示'}));
  expect(screen.getByText(warning)).toBeDefined();
});

test('replying indicator follows activity and disappears when complete', () => {
  const {rerender}=render(<ChatScreen messages={[]} activity="replying"/>);
  expect(screen.getByRole('status').textContent).toContain('正在回复');
  rerender(<ChatScreen messages={[]} activity="retrying"/>);
  expect(screen.getByRole('status').textContent).toContain('正在重试');
  rerender(<ChatScreen messages={[]}/>);
  expect(screen.queryByRole('status')).toBeNull();
});

test('superseded reply remains available in a collapsed, inert bubble', () => {
  render(<ChatScreen messages={[{ id: 'old-reply', role: 'assistant', text: '这是已显示的一段旧回复。', assistantState: 'superseded', delivery: 'saved', tts: { status: 'ready' }, confirmation: { id: 'confirmation-1', summary: '记录血压 140/90', about: '王阿姨', editFields:[], status: 'pending' } }]} />);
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

test.each(['pending','approved'] as const)('legacy confirmation %s does not add a card to the model reply', status => {
  render(<ChatScreen messages={[{ id: 'reply', role: 'assistant', text: '模型自然回复。', delivery: 'saved', assistantState: 'complete', confirmation: { id: 'c1', summary: '记录虚构过敏', about: '虚构成员', editFields:[], status } }]} />);
  expect(screen.getByText('模型自然回复。')).toBeDefined();
  expect(screen.queryByText('记录虚构过敏')).toBeNull();
  expect(screen.queryByRole('button', {name:'确认记录'})).toBeNull();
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


test('shows server date and time in a semantic muted timestamp for each message, including superseded replies',()=>{
 render(<ChatScreen messages={[
  {id:'user',role:'user',text:'虚构消息',delivery:'saved',createdAt:'2026-10-27T03:04:00.000Z'},
  {id:'assistant',role:'assistant',text:'虚构回复',delivery:'saved',assistantState:'superseded',createdAt:'2026-10-28T05:06:00.000Z'},
  {id:'unknown',role:'system',text:'没有服务端时间',delivery:'saved'},
 ]}/>);
 const dates=document.querySelectorAll('time.message-time');
 expect(dates).toHaveLength(2);
 expect(dates[0]?.getAttribute('datetime')).toBe('2026-10-27T03:04:00.000Z');
 expect(dates[0]?.textContent).toMatch(/2026-10-27 \d{2}:04/);
 expect(dates[1]?.textContent).toMatch(/2026-10-28 \d{2}:06/);
});

test('shows original images and captions, with a recoverable image load failure', () => {
 const messages=[{id:'photo',role:'user' as const,text:'午餐',delivery:'saved' as const,attachments:[{id:'image-1',fileName:'meal.png',mediaType:'image/png'}]}];
 const {rerender}=render(<ChatScreen messages={messages}/>);
 expect(screen.getByText('午餐')).toBeDefined();
 expect(screen.getByRole('link',{name:'查看原图：meal.png'}).getAttribute('href')).toBe('/api/v1/attachments/image-1/content');
 fireEvent.error(screen.getByAltText('meal.png'));
 expect(screen.getByText('图片暂时无法加载')).toBeDefined();
 fireEvent.click(screen.getByRole('button',{name:'重试加载图片'}));
 expect(screen.getByAltText('meal.png').getAttribute('src')).toContain('retry=1');
 rerender(<ChatScreen messages={messages.map(m=>({...m,text:'',attachments:[...m.attachments,{id:'image-2',fileName:'second.png',mediaType:'image/png'}]}))}/>);
 expect(screen.getByAltText('second.png')).toBeDefined();
});
