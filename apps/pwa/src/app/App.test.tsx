// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen,waitFor } from '@testing-library/react';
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
  expect(screen.getByRole('img',{name:'消息已保存'})).toBeDefined();
  expect(screen.queryByText('已保存')).toBeNull();
  expect(screen.queryByText(/今日待办|提醒|通知/)).toBeNull();
  expect(screen.getByRole('textbox', { name: '消息' })).toBeDefined();
});

test.each(['offline','session_invalid'] as const)('does not claim the assistant is replying while %s',connection=>{
 render(<MemoryRouter><App model={{...chatModel,assistantActivity:'replying',session:{kind:'active',memberName:'王阿姨',connection}}}/></MemoryRouter>);
 expect(screen.queryByText('正在回复…')).toBeNull();
});

test('memory management starts as an editable chat draft instead of writing data immediately', () => {
  const onSend=vi.fn();
  render(<MemoryRouter><App model={chatModel} actions={{onSend}} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'打开菜单'}));
  fireEvent.click(screen.getByRole('button',{name:'记忆管理'}));
  expect((screen.getByRole('textbox',{name:'消息'}) as HTMLTextAreaElement).value).toBe('请帮我查看和管理我的记忆');
  expect(onSend).not.toHaveBeenCalled();
});

test('confirmation modification stays in its form and never enters the chat composer', () => {
  const onSend=vi.fn(),onModifyConfirmation=vi.fn(async()=>true);
  const model={...chatModel,messages:[{id:'assistant-confirmation',role:'assistant' as const,text:'请确认',delivery:'saved' as const,assistantState:'complete' as const,confirmation:{id:'c1',summary:'体重 72.3 公斤',about:'王阿姨',editFields:[{key:'value' as const,label:'数值',kind:'number' as const,value:'72.3',minimum:0.1,maximum:1000,step:0.1,suffix:'公斤'}],status:'pending' as const}}]};
  render(<MemoryRouter><App model={model} actions={{onSend,onModifyConfirmation}} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'修改'}));
  expect(screen.getByLabelText('数值')).toBeDefined();
  expect((screen.getByRole('textbox',{name:'消息'}) as HTMLTextAreaElement).value).toBe('');
  expect(onSend).not.toHaveBeenCalled();
});

test('memory cards open controlled editing and complex memories return to the composer', () => {
  const onEditMemory=vi.fn(),onRetractMemory=vi.fn();
  const withMemory={...chatModel,messages:[{id:'assistant-memory',role:'assistant' as const,text:'我记住了',delivery:'saved' as const,assistantState:'complete' as const,memory:{id:'20000000-0000-7000-8000-000000000301',summary:'复杂记忆',about:'王阿姨',status:'active' as const}}],memoryEditor:{id:'20000000-0000-7000-8000-000000000301',status:'active' as const,version:2,summary:'复杂记忆',editMode:'conversation' as const,fields:[]}};
  render(<MemoryRouter><App model={withMemory} actions={{onEditMemory,onRetractMemory}} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'修改记忆'}));
  expect(onEditMemory).toHaveBeenCalledWith('20000000-0000-7000-8000-000000000301');
  fireEvent.click(screen.getByRole('button',{name:'撤回记忆'}));
  expect(onRetractMemory).toHaveBeenCalledWith('20000000-0000-7000-8000-000000000301');
  fireEvent.click(screen.getByRole('button',{name:'在对话中修改'}));
  expect((screen.getByRole('textbox',{name:'消息'}) as HTMLTextAreaElement).value).toBe('我想修改这条记忆：复杂记忆');
});

test('memory editor moves focus inside, closes on Escape, and returns focus to its opener', () => {
  const onCloseMemoryEditor=vi.fn();
  const memoryEditor={id:'20000000-0000-7000-8000-000000000301',status:'active' as const,version:2,summary:'体重 70 kg',editMode:'fields' as const,fields:[{key:'value',label:'数值',kind:'number' as const,value:'70'}]};
  const view=render(<MemoryRouter><App model={chatModel} actions={{onCloseMemoryEditor}} /></MemoryRouter>);
  const opener=screen.getByRole('button',{name:'打开菜单'});
  opener.focus();
  view.rerender(<MemoryRouter><App model={{...chatModel,memoryEditor}} actions={{onCloseMemoryEditor}} /></MemoryRouter>);
  expect(document.activeElement).toBe(screen.getByRole('button',{name:'关闭记忆编辑'}));
  fireEvent.keyDown(screen.getByRole('dialog',{name:'修改记忆'}),{key:'Escape'});
  expect(onCloseMemoryEditor).toHaveBeenCalledOnce();
  view.rerender(<MemoryRouter><App model={chatModel} actions={{onCloseMemoryEditor}} /></MemoryRouter>);
  expect(document.activeElement).toBe(opener);
});

test('sending adds a clearly transient message before the server has saved it', () => {
  const onSend = vi.fn(),scrollTo=vi.fn();
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{callback(0);return 1;});
  Object.defineProperty(window,'scrollTo',{value:scrollTo,writable:true,configurable:true});
  render(<MemoryRouter><App model={chatModel} actions={{ onSend }} /></MemoryRouter>);
  fireEvent.change(screen.getByRole('textbox', { name: '消息' }), { target: { value: '晚饭后吃药' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  expect(onSend).toHaveBeenCalledWith('晚饭后吃药',expect.any(String));
  expect(screen.getByRole('img',{name:'消息正在发送'})).toBeDefined();
  expect(screen.getByText('晚饭后吃药',{selector:'article > p:first-child'})).toBeDefined();
  expect(scrollTo).toHaveBeenCalledWith({top:document.documentElement.scrollHeight,behavior:'auto'});
});

test('retrying an offline draft reuses its failed bubble instead of rendering a duplicate', () => {
  const onSend=vi.fn(()=>new Promise<boolean>(()=>undefined));
  const offline={...chatModel,session:{kind:'active' as const,memberName:'王阿姨',connection:'offline' as const}};
  const view=render(<MemoryRouter><App model={offline} actions={{onSend}} /></MemoryRouter>);
  fireEvent.change(screen.getByRole('textbox',{name:'消息'}),{target:{value:'虚构弱网消息'}});
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(screen.getAllByText('虚构弱网消息',{selector:'article > p:first-child'})).toHaveLength(1);
  expect(screen.getByRole('img',{name:'消息未发送，请重试'})).toBeDefined();

  view.rerender(<MemoryRouter><App model={chatModel} actions={{onSend}} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(onSend).toHaveBeenCalledOnce();
  expect(screen.getAllByText('虚构弱网消息',{selector:'article > p:first-child'})).toHaveLength(1);
  expect(screen.getByRole('img',{name:'消息正在发送'})).toBeDefined();
});

test('restores the draft when an apparently online send fails',async()=>{const onSend=vi.fn(async()=>{throw new Error('network lost');});render(<MemoryRouter><App model={chatModel} actions={{onSend}}/></MemoryRouter>);const input=screen.getByRole('textbox',{name:'消息'});fireEvent.change(input,{target:{value:'弱网草稿'}});fireEvent.click(screen.getByRole('button',{name:'发送'}));await waitFor(()=>expect((input as HTMLTextAreaElement).value).toBe('弱网草稿'));expect(screen.getByRole('img',{name:'消息未发送，请重试'})).toBeDefined();});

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


test('keeps the same activity row while transport reconnects, then removes it at completion',()=>{
 const model={...chatModel,assistantActivity:'replying' as const};
 const {rerender}=render(<MemoryRouter><App model={model}/></MemoryRouter>);
 const indicator=screen.getByText('正在回复…').closest('.typing-row');
 rerender(<MemoryRouter><App model={{...model,session:{kind:'active',memberName:'王阿姨',connection:'reconnecting'}}}/></MemoryRouter>);
 expect(screen.getByText('正在重连…').closest('.typing-row')).toBe(indicator);
 rerender(<MemoryRouter><App model={model}/></MemoryRouter>);
 expect(screen.getByText('正在回复…').closest('.typing-row')).toBe(indicator);
 rerender(<MemoryRouter><App model={chatModel}/></MemoryRouter>);
 expect(document.querySelector('.typing-row')).toBeNull();
});
