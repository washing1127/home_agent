import { Route, Routes } from 'react-router-dom';
import { useState } from 'react';
import { ChatComposer } from '../features/chat/ChatComposer';
import { ChatScreen } from '../features/chat/ChatScreen';
import type { AttachmentModel, ChatMessage, ConnectionState, PwaUiActions, TodoModel } from '../features/chat/types';
import { TodoPanel } from '../features/todos/TodoPanel';
import './app.css';

export interface PwaUiModel {
  readonly session: { readonly kind: 'active'; readonly memberName: string; readonly connection: ConnectionState } | { readonly kind: 'invite' } | { readonly kind: 'invalid' };
  readonly messages: readonly ChatMessage[];
  readonly attachments?: readonly AttachmentModel[] | undefined;
  readonly todos: readonly TodoModel[];
  readonly actionError?: string;
  readonly notification?: { readonly status: 'available' | 'enabling' | 'enabled' | 'denied' | 'unavailable' };
}

export interface AppProps {
  readonly model?: PwaUiModel | undefined;
  readonly actions?: PwaUiActions | undefined;
}

const defaultModel: PwaUiModel = { session: { kind: 'invite' }, messages: [], todos: [] };
const scrollPageToEnd=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'auto'})));

function LoginView({ onLogin, error }: { readonly onLogin?: PwaUiActions['onLogin'] | undefined;readonly error?:string|undefined }) {
  return <main className="invite-view">
    <h1>登录家庭健康助理</h1>
    <form onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void onLogin?.(String(data.get('username')??''),String(data.get('password')??''));}}>
      <label htmlFor="username">用户名</label><input id="username" name="username" autoComplete="username" required />
      <label htmlFor="password">密码</label><input id="password" name="password" type="password" autoComplete="current-password" required />
      <button type="submit">登录</button>
    </form>
    {error?<p role="alert">{error}</p>:null}
  </main>;
}

function ChatHome({ model, actions }: { readonly model: PwaUiModel; readonly actions?: PwaUiActions | undefined }) {
  const [showTodos, setShowTodos] = useState(false);
  const [optimisticMessages, setOptimisticMessages] = useState<readonly ChatMessage[]>([]);
  if (model.session.kind === 'invalid') return <LoginView onLogin={actions?.onLogin} error="登录已失效，请重新登录。"/>;
  const member = model.session.kind === 'active' ? model.session : undefined;
  if (member === undefined) return <LoginView onLogin={actions?.onLogin} error={model.actionError}/>;
  const offline = member.connection === 'offline';
  const messages = [...model.messages, ...optimisticMessages];
  const submit = (text: string): boolean => {
    const delivery = offline ? 'send_failed' : 'transient';
    const id = `local-${crypto.randomUUID()}`;
    setOptimisticMessages((current) => [...current, { id, role: 'user', text, delivery }]);
    scrollPageToEnd();
    if (offline) return false;
    Promise.resolve(actions?.onSend?.(text)).then((saved) => {
      if (saved === false) return;
      setOptimisticMessages((current) => current.filter((message) => message.id !== id));
    }).catch(() => {
      setOptimisticMessages((current) => current.map((message) => message.id === id ? { ...message, delivery: 'send_failed' } : message));
    });
    return true;
  };
  const todoCount = model.todos.filter((todo) => todo.state === 'due' || todo.state === 'overdue' || todo.state === 'upcoming').length;

  const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return <main className="pwa-shell" data-reduced-motion={reducedMotion ? 'true' : 'false'}>
    <header className="app-header">
      <div><h1>家庭健康助理</h1><p>{member.memberName}</p><p role="status" aria-live="polite">{offline ? '当前离线，消息尚未发送' : member.connection === 'reconnecting' ? '正在重新连接' : member.connection === 'session_invalid' ? '登录已失效，请联系管理员重新邀请' : '连接正常'}</p></div>
      <div className="header-actions">
        {model.notification?.status === 'available' ? <button type="button" onClick={() => { void actions?.onEnableNotifications?.(); }}>开启通知</button> : null}
        {model.notification?.status === 'enabling' ? <p role="status">正在开启通知</p> : null}
        {model.notification?.status === 'enabled' ? <p role="status">通知已开启</p> : null}
        {model.notification?.status === 'denied' ? <p role="status">通知权限已关闭，可在浏览器设置中重新开启</p> : null}
        <button type="button" aria-expanded={showTodos} onClick={() => setShowTodos((value) => !value)}>今日待办，{todoCount} 项</button>
        <button type="button" onClick={()=>{void actions?.onLogout?.();}}>退出登录</button>
      </div>
    </header>
    {offline ? <p className="offline-notice" role="status">当前离线，消息尚未发送</p> : null}
    {model.actionError ? <p className="offline-notice" role="alert">{model.actionError}</p> : null}
    {showTodos ? <TodoPanel todos={model.todos} onTodoAction={actions?.onTodoAction} /> : null}
    <ChatScreen messages={messages} attachments={model.attachments} actions={actions} />
    <ChatComposer disabled={member.connection === 'session_invalid'} hasReadyAttachment={model.attachments?.some(item => item.state === 'stored')} onSend={submit} onAddAttachment={actions?.onAddAttachment} />
  </main>;
}

export function App({ model = defaultModel, actions }: AppProps) {
  return (
    <Routes>
      <Route path="/" element={<ChatHome model={model} actions={actions} />} />
      <Route path="*" element={<main><h1>页面不存在</h1></main>} />
    </Routes>
  );
}
