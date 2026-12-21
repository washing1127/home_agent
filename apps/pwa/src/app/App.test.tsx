// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App, type PwaUiModel } from './App';
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{callback(0);return 1;});
  vi.stubGlobal('scrollTo',vi.fn());
});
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
  expect(screen.queryByText('王阿姨')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'打开菜单'}));
  expect(screen.getByText('王阿姨')).toBeDefined();
  fireEvent.click(screen.getByRole('button',{name:'关闭菜单'}));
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

test('chat hides legacy confirmation and memory cards while retaining model prose', () => {
  const model={...chatModel,messages:[{id:'assistant-cards',role:'assistant' as const,text:'已记下，今天可以继续保持。',delivery:'saved' as const,assistantState:'complete' as const,confirmation:{id:'c1',summary:'体重 72 公斤',about:'王阿姨',editFields:[],status:'pending' as const},memory:{id:'m1',summary:'{"healthGoal":"运动"}',about:'王阿姨',status:'active' as const}}]};
  render(<MemoryRouter><App model={model}/></MemoryRouter>);
  expect(screen.getByText('已记下，今天可以继续保持。')).toBeDefined();
  expect(screen.queryByRole('button',{name:'确认记录'})).toBeNull();
  expect(screen.queryByRole('button',{name:'修改记忆'})).toBeNull();
  expect(screen.queryByText(/healthGoal/)).toBeNull();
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

test('accepted text clears the draft and stays transient until acknowledged', () => {
  const onSend = vi.fn(() => true);
  const view = render(<MemoryRouter><App model={chatModel} actions={{onSend}} /></MemoryRouter>);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox',{name:'消息'});
  fireEvent.change(input,{target:{value:'晚饭后吃药'}});
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(onSend).toHaveBeenCalledWith('晚饭后吃药');
  expect(input.value).toBe('');
  expect(window.scrollTo).toHaveBeenCalledWith({top:document.documentElement.scrollHeight,behavior:'auto'});
  const pending: PwaUiModel = {...chatModel, messages:[{id:'pending',role:'user',text:'晚饭后吃药',delivery:'transient'}]};
  view.rerender(<MemoryRouter><App model={pending} actions={{onSend}} /></MemoryRouter>);
  expect(screen.getByText('晚饭后吃药')).toBeDefined();
  expect(screen.getByText('正在发送')).toBeDefined();
  expect(screen.queryByRole('img',{name:'消息已保存'})).toBeNull();
});

test('an uploading photo can be sent immediately, a failed draft must be fixed first', () => {
  const onSend = vi.fn(() => true);
  const draft = (state:'uploading'|'failed') => <MemoryRouter>
    <App model={{...chatModel, attachments:[{id:'photo',fileName:'早餐.jpg',state}]}} actions={{onSend}} />
  </MemoryRouter>;
  const view = render(draft('uploading'));
  const button = screen.getByRole('button',{name:'发送'});
  fireEvent.click(button);
  expect(onSend).toHaveBeenCalledWith('');
  view.rerender(draft('failed'));
  expect(button.hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button',{name:'移除早餐.jpg'})).toBeDefined();
});

test('an offline draft stays editable until accepted once online', () => {
  const onSend = vi.fn(()=>true);
  const offline = {...chatModel,session:{kind:'active' as const,memberName:'王阿姨',connection:'offline' as const}};
  const view = render(<MemoryRouter><App model={offline} actions={{onSend}} /></MemoryRouter>);
  const input = screen.getByRole('textbox',{name:'消息'}) as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:'虚构弱网消息'}});
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(input.value).toBe('虚构弱网消息');
  expect(screen.getByText(/尚未保存/)).toBeDefined();
  expect(onSend).not.toHaveBeenCalled();
  view.rerender(<MemoryRouter><App model={chatModel} actions={{onSend}} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(onSend).toHaveBeenCalledOnce();
  expect(input.value).toBe('');
});

test('rejected submissions preserve text and failed messages keep their own actions', () => {
  const onRetryMessage=vi.fn(), onCancelMessage=vi.fn();
  const model:PwaUiModel={...chatModel,messages:[{id:'failed',role:'user',text:'上一条',delivery:'send_failed'}]};
  render(<MemoryRouter><App model={model} actions={{onSend:()=>false,onRetryMessage,onCancelMessage}}/></MemoryRouter>);
  const input=screen.getByRole('textbox',{name:'消息'}) as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:'弱网草稿'}});
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  fireEvent.click(screen.getByRole('button',{name:'重试'}));
  expect(onRetryMessage).toHaveBeenCalledWith('failed');
  fireEvent.click(screen.getByRole('button',{name:'放弃重试'}));
  expect(onCancelMessage).toHaveBeenCalledWith('failed');
  expect(input.value).toBe('弱网草稿');
});

test('signed-out people enter only their username', () => {
  const onLogin=vi.fn();
  render(<MemoryRouter><App model={{ session: { kind: 'invite' }, messages: [], todos: [] }} actions={{onLogin}} /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: '登录家庭助手' })).toBeDefined();
  const username=screen.getByLabelText('用户名');
  expect(screen.queryByLabelText('密码')).toBeNull();
  fireEvent.input(username,{target:{value:'alice'}});
  fireEvent.submit(screen.getByRole('button',{name:'登录'}).closest('form')!);
  expect(onLogin).toHaveBeenCalledWith('alice');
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

test.each([
  ['相册','image/jpeg,image/png,image/webp','sample.jpg','image/jpeg'],
  ['文件','application/pdf','report.pdf','application/pdf'],
  ['录音','audio/*','sample.webm','audio/webm'],
])('菜单中的%s只选择现有附件，不发送、不丢草稿', (label, accept, name, type) => {
  const onSend=vi.fn(),onAddAttachment=vi.fn();
  render(<MemoryRouter><App model={chatModel} actions={{onSend,onAddAttachment}}/></MemoryRouter>);
  const draft=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'消息'});
  fireEvent.change(draft,{target:{value:'早餐'}});
  const open=screen.getByRole('button',{name:'打开菜单'});
  fireEvent.click(open);
  const dialog=screen.getByRole('dialog',{name:'家庭助手菜单'});
  expect(dialog.querySelectorAll('input[type=file]')).toHaveLength(3);
  expect(dialog.querySelector('[capture]')).toBeNull();
  const input=dialog.querySelector<HTMLInputElement>('input[accept="'+accept+'"]')!;
  const pick=vi.spyOn(input,'click');
  fireEvent.click(screen.getByRole('button',{name:label}));
  expect(pick).toHaveBeenCalledOnce();
  fireEvent.change(input,{target:{files:[]}});
  expect(onAddAttachment).not.toHaveBeenCalled();
  const file=new File(['sample'],name,{type});
  fireEvent.change(input,{target:{files:[file]}});
  expect(onAddAttachment).toHaveBeenCalledExactlyOnceWith(file);
  expect(onSend).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(open);
  expect(draft.value).toBe('早餐');
});
