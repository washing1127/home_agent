import { Route, Routes } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import type { UiPreferencesView } from '@home-health/contracts';
import { ChatComposer } from '../features/chat/ChatComposer';
import { ChatScreen } from '../features/chat/ChatScreen';
import type { AssistantActivity, AttachmentModel, ChatMessage, ConnectionState, PwaUiActions, TodoModel } from '../features/chat/types';
import './app.css';
import { AppMenu } from '../features/settings/AppMenu';
import { MemoryEditor } from '../features/confirmations/MemoryEditor';
import type { MemoryView } from '../api/schemas';
import {PrimaryStatus} from '../features/status/PrimaryStatus';

export interface PwaUiModel {
  readonly session: { readonly kind: 'active'; readonly memberName: string; readonly connection: ConnectionState } | { readonly kind: 'invite' } | { readonly kind: 'invalid' };
  readonly messages: readonly ChatMessage[];
  readonly attachments?: readonly AttachmentModel[] | undefined;
  readonly todos: readonly TodoModel[];
  readonly uiPreferences?: UiPreferencesView;
  readonly actionError?: string;
  readonly memoryEditor?: MemoryView;
  readonly assistantActivity?: AssistantActivity;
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
  const [requestedDraft,setRequestedDraft]=useState<string>();
  const retryDraft=useRef<{id:string;text:string;clientMessageKey:string}|undefined>(undefined);
  const memoryEditorOpener=useRef<HTMLElement|null>(null);
  const memoryEditorClose=useRef<HTMLButtonElement|null>(null);
  const fontScale=model.uiPreferences?.fontScale??'system';
  useEffect(()=>{
    const root=document.documentElement,previous=root.dataset.fontScale;
    root.dataset.fontScale=fontScale;
    return()=>{if(previous===undefined)delete root.dataset.fontScale;else root.dataset.fontScale=previous;};
  },[fontScale]);
  useEffect(()=>{
    if(model.memoryEditor){
      memoryEditorOpener.current=document.activeElement as HTMLElement;
      memoryEditorClose.current?.focus();
    }else memoryEditorOpener.current?.focus();
  },[model.memoryEditor]);
  if (model.session.kind === 'invalid') return <LoginView onLogin={actions?.onLogin} error="登录已失效，请重新登录。"/>;
  const member = model.session.kind === 'active' ? model.session : undefined;
  if (member === undefined) return <LoginView onLogin={actions?.onLogin} error={model.actionError}/>;
  const offline = member.connection === 'offline';
  const messages = [...model.messages, ...optimisticMessages];
  const submit = (text: string): boolean | void | Promise<boolean | void> => {
    const delivery = offline ? 'send_failed' : 'transient';
    const retry=retryDraft.current?.text===text?retryDraft.current:undefined;
    const id = retry?.id??`local-${crypto.randomUUID()}`,clientMessageKey=retry?.clientMessageKey??crypto.randomUUID();
    setOptimisticMessages((current) => retry
      ? current.map(message=>message.id===id?{...message,delivery}:message)
      : [...current, { id, role: 'user', text, delivery }]);
    scrollPageToEnd();
    if (offline) {retryDraft.current={id,text,clientMessageKey};return false;}
    return Promise.resolve(actions?.onSend?.(text,clientMessageKey)).then((saved) => {
      if (saved === false) return;
      if(retryDraft.current?.id===id)retryDraft.current=undefined;
      setOptimisticMessages((current) => current.filter((message) => message.id !== id));
      return saved;
    }).catch(() => {
      retryDraft.current={id,text,clientMessageKey};
      setOptimisticMessages((current) => current.map((message) => message.id === id ? { ...message, delivery: 'send_failed' } : message));
      throw new Error('message send failed');
    });
  };
  const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const statusLabel=offline?'离线':member.connection==='reconnecting'?'正在重连':member.connection==='session_invalid'?'登录已失效':'在线';
  return <main className="pwa-shell" data-reduced-motion={reducedMotion ? 'true' : 'false'} data-font-scale={fontScale}>
    <header className="app-header">
      <div className="header-title"><div><h1>家庭助手</h1><span className={`connection-dot connection-dot--${member.connection}`} role="status" aria-label={statusLabel} /></div><p>{member.memberName}</p></div>
      <div className="header-actions">
        <AppMenu fontScale={fontScale} onFontScaleChange={value=>actions?.onFontScaleChange?.(value)} onAvatarChange={(target,file)=>actions?.onAvatarChange?.(target,file)} onMemoryManage={()=>setRequestedDraft('请帮我查看和管理我的记忆')} onLogout={()=>{void actions?.onLogout?.();}} />
      </div>
    </header>
    <PrimaryStatus input={{connection:member.connection,hasUnsentMessage:messages.some(message=>message.delivery==='send_failed'),hasSavedAgentFailure:messages.some(message=>message.delivery==='saved'&&message.assistantState==='failed'),hasSavedAttachmentFailure:Boolean(model.attachments?.some(item=>item.state==='failed'&&item.serverId)),hasUnsavedAttachmentFailure:Boolean(model.attachments?.some(item=>item.state==='failed'&&!item.serverId)),...(model.actionError?{actionError:model.actionError}:{})}}/>
    <ChatScreen messages={messages} attachments={model.attachments} actions={actions} memberName={member.memberName} memberAvatarUrl={model.uiPreferences?.memberAvatar?.contentUrl} assistantAvatarUrl={model.uiPreferences?.assistantAvatar?.contentUrl} activity={member.connection==='online'?model.assistantActivity:member.connection==='reconnecting'&&model.assistantActivity?'reconnecting':undefined} />
    {model.memoryEditor?<dialog open aria-label="修改记忆" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();actions?.onCloseMemoryEditor?.();}}}><div className="menu-heading"><strong>修改记忆</strong><button ref={memoryEditorClose} type="button" className="icon-button" aria-label="关闭记忆编辑" onClick={actions?.onCloseMemoryEditor}>×</button></div><MemoryEditor memoryId={model.memoryEditor.id} version={model.memoryEditor.version} editMode={model.memoryEditor.editMode} summary={model.memoryEditor.summary} fields={model.memoryEditor.fields} onSave={input=>actions?.onSaveMemory?.(input)} onConversation={draft=>{setRequestedDraft(draft);actions?.onCloseMemoryEditor?.();}}/></dialog>:null}
    <ChatComposer disabled={member.connection === 'session_invalid'} requestedDraft={requestedDraft} hasReadyAttachment={model.attachments?.some(item => item.state === 'stored')} onSend={submit} onAddAttachment={actions?.onAddAttachment} />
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
