import { Route, Routes } from 'react-router-dom';
import { useRef, useState } from 'react';
import { ChatComposer } from '../features/chat/ChatComposer';
import { ChatScreen } from '../features/chat/ChatScreen';
import type { AttachmentModel, ChatMessage, ConnectionState, PwaUiActions, TodoModel } from '../features/chat/types';
import './app.css';

export interface PwaUiModel {
  readonly session: { readonly kind: 'active'; readonly memberName: string; readonly connection: ConnectionState } | { readonly kind: 'invite' } | { readonly kind: 'invalid' };
  readonly messages: readonly ChatMessage[];
  readonly attachments?: readonly AttachmentModel[] | undefined;
  readonly todos: readonly TodoModel[];
  readonly actionError?: string;
}

export interface AppProps {
  readonly model?: PwaUiModel | undefined;
  readonly actions?: PwaUiActions | undefined;
}

const defaultModel: PwaUiModel = { session: { kind: 'invite' }, messages: [], todos: [] };
const scrollPageToEnd=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'auto'})));

function LoginView({ onLogin, error }: { readonly onLogin?: PwaUiActions['onLogin'] | undefined;readonly error?:string|undefined }) {
  return <main className="invite-view">
    <img className="brand-mark" src="/icons/app-icon.svg" alt="" width="88" height="88" />
    <div className="login-intro"><h1>登录家庭助手</h1><p>陪家人记录、整理和查找重要信息。</p></div>
    <form onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void onLogin?.(String(data.get('username')??''),String(data.get('password')??''));}}>
      <label htmlFor="username">用户名</label><input id="username" name="username" autoComplete="username" required />
      <label htmlFor="password">密码</label><input id="password" name="password" type="password" autoComplete="current-password" required />
      <button type="submit">登录</button>
    </form>
    <p className="login-help">账号由家庭管理员创建。</p>
    {error?<p role="alert">{error}</p>:null}
  </main>;
}

function ChatHome({ model, actions }: { readonly model: PwaUiModel; readonly actions?: PwaUiActions | undefined }) {
  const [optimisticMessages, setOptimisticMessages] = useState<readonly ChatMessage[]>([]);
  const retryDraft=useRef<{id:string;text:string;clientMessageKey:string}|undefined>(undefined);
  if (model.session.kind === 'invalid') return <LoginView onLogin={actions?.onLogin} error="登录已失效，请重新登录。"/>;
  const member = model.session.kind === 'active' ? model.session : undefined;
  if (member === undefined) return <LoginView onLogin={actions?.onLogin} error={model.actionError}/>;
  const offline = member.connection === 'offline';
  const messages = [...model.messages, ...optimisticMessages];
  const submit = (text: string): boolean => {
    const delivery = offline ? 'send_failed' : 'transient';
    const retry=retryDraft.current?.text===text?retryDraft.current:undefined;
    const id = retry?.id??`local-${crypto.randomUUID()}`,clientMessageKey=retry?.clientMessageKey??crypto.randomUUID();
    setOptimisticMessages((current) => retry
      ? current.map(message=>message.id===id?{...message,delivery}:message)
      : [...current, { id, role: 'user', text, delivery }]);
    scrollPageToEnd();
    if (offline) {retryDraft.current={id,text,clientMessageKey};return false;}
    Promise.resolve(actions?.onSend?.(text,clientMessageKey)).then((saved) => {
      if (saved === false) return;
      if(retryDraft.current?.id===id)retryDraft.current=undefined;
      setOptimisticMessages((current) => current.filter((message) => message.id !== id));
    }).catch(() => {
      retryDraft.current={id,text,clientMessageKey};
      setOptimisticMessages((current) => current.map((message) => message.id === id ? { ...message, delivery: 'send_failed' } : message));
    });
    return true;
  };
  const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return <main className="pwa-shell" data-reduced-motion={reducedMotion ? 'true' : 'false'}>
    <header className="app-header">
      <div><h1>家庭健康助理</h1><p>{member.memberName}</p><p role="status" aria-live="polite">{offline ? '当前离线，消息尚未发送' : member.connection === 'reconnecting' ? '正在重新连接' : member.connection === 'session_invalid' ? '登录已失效，请联系管理员重新邀请' : '连接正常'}</p></div>
      <div className="header-actions">
        <button type="button" onClick={()=>{void actions?.onLogout?.();}}>退出登录</button>
      </div>
    </header>
    {offline ? <p className="offline-notice" role="status">当前离线，消息尚未发送</p> : null}
    {model.actionError ? <p className="offline-notice" role="alert">{model.actionError}</p> : null}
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
