// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { App, type PwaUiModel } from './App';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

const chatModel: PwaUiModel = {
  session: { kind: 'active', memberName: '王阿姨', connection: 'online' },
  messages: [{ id: 'saved-user-message', role: 'user', text: '今天量了血压', delivery: 'saved' }],
  todos: [{ id: 'todo-1', title: '服用晚间药物', timing: '今天 20:00', state: 'due' }]
};

test('chat is the mobile-first home screen with compact assistant title and adjacent status dot', () => {
  render(<MemoryRouter><App model={chatModel} /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: '家庭助手' })).toBeDefined();
  expect(screen.getByLabelText('在线')).toBeDefined();
  expect(screen.queryByText('在线')).toBeNull();
  expect(screen.getByText('王阿姨')).toBeDefined();
  expect(screen.getByText('今天量了血压')).toBeDefined();
  expect(screen.getByText('已保存')).toBeDefined();
  expect(screen.queryByText(/今日待办|提醒|通知/)).toBeNull();
  expect(screen.getByRole('textbox', { name: '消息' })).toBeDefined();
});

test('sending adds a clearly transient message before the server has saved it', () => {
  const onSend = vi.fn(),scrollTo=vi.fn();
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{callback(0);return 1;});
  Object.defineProperty(window,'scrollTo',{value:scrollTo,writable:true,configurable:true});
  render(<MemoryRouter><App model={chatModel} actions={{ onSend }} /></MemoryRouter>);
  fireEvent.change(screen.getByRole('textbox', { name: '消息' }), { target: { value: '晚饭后吃药' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  expect(onSend).toHaveBeenCalledWith('晚饭后吃药',expect.any(String));
  expect(screen.getByText('正在发送')).toBeDefined();
  expect(screen.getByText('晚饭后吃药')).toBeDefined();
  expect(scrollTo).toHaveBeenCalledWith({top:document.documentElement.scrollHeight,behavior:'auto'});
});

test('retrying an offline draft reuses its failed bubble instead of rendering a duplicate', () => {
  const onSend=vi.fn(()=>new Promise<boolean>(()=>undefined));
  const offline={...chatModel,session:{kind:'active' as const,memberName:'王阿姨',connection:'offline' as const}};
  const view=render(<MemoryRouter><App model={offline} actions={{onSend}} /></MemoryRouter>);
  fireEvent.change(screen.getByRole('textbox',{name:'消息'}),{target:{value:'虚构弱网消息'}});
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(screen.getAllByText('虚构弱网消息',{selector:'article > p:first-child'})).toHaveLength(1);
  expect(screen.getByText('未发送')).toBeDefined();

  view.rerender(<MemoryRouter><App model={chatModel} actions={{onSend}} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(onSend).toHaveBeenCalledOnce();
  expect(screen.getAllByText('虚构弱网消息',{selector:'article > p:first-child'})).toHaveLength(1);
  expect(screen.getByText('正在发送')).toBeDefined();
});

test('signed-out people can submit password-manager populated native fields', () => {
  const onLogin=vi.fn();
  render(<MemoryRouter><App model={{ session: { kind: 'invite' }, messages: [], todos: [] }} actions={{onLogin}} /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: '登录家庭助手' })).toBeDefined();
  const username=screen.getByLabelText('用户名'),password=screen.getByLabelText('密码');
  fireEvent.input(username,{target:{value:'alice'}});fireEvent.input(password,{target:{value:'fictional-password'}});
  fireEvent.submit(screen.getByRole('button',{name:'登录'}).closest('form')!);
  expect(onLogin).toHaveBeenCalledWith('alice','fictional-password');
  expect(screen.queryByRole('textbox', { name: '消息' })).toBeNull();
});
test('unknown routes render a plain not-found page', () => {
  render(<MemoryRouter initialEntries={['/missing']}><App model={chatModel} /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: '页面不存在' })).toBeDefined();
});

test('v1 never exposes or invokes browser notification enrollment', () => {
  const onEnableNotifications = vi.fn();
  const legacyModel={...chatModel,notification:{status:'available'}} as unknown as PwaUiModel;
  render(<MemoryRouter><App model={legacyModel} actions={{ onEnableNotifications } as never} /></MemoryRouter>);
  expect(screen.queryByRole('button', { name: '开启通知' })).toBeNull();
  expect(onEnableNotifications).not.toHaveBeenCalled();
});
