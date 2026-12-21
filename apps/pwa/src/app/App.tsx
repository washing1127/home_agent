import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ScaleAccess } from '../features/scale/ScaleBar';
import { FamilyPage, type FamilyAccess } from '../features/family/FamilyPage';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { UiPreferencesView } from '@home-health/contracts';
import { ChatComposer } from '../features/chat/ChatComposer';
import {HistoryPage} from '../features/history/HistoryPage';
import type {HistoryAccess} from '../features/history/pages';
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
  readonly processingFailures?: readonly AttachmentModel[];
  readonly attachments?: readonly AttachmentModel[] | undefined;
  readonly todos: readonly TodoModel[];
  readonly uiPreferences?: UiPreferencesView;
  readonly actionError?: string;
  readonly memoryEditor?: MemoryView;
  readonly assistantActivity?: AssistantActivity;
}

export interface AppProps {
  readonly history?: HistoryAccess | undefined;
  readonly scale?: ScaleAccess | undefined;
  readonly family?: FamilyAccess | undefined;
  readonly model?: PwaUiModel | undefined;
  readonly actions?: PwaUiActions | undefined;
}

const defaultModel: PwaUiModel = { session: { kind: 'invite' }, messages: [], todos: [] };
const scrollPageToEnd=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'auto'})));

function LoginView({ onLogin, error }: { readonly onLogin?: PwaUiActions['onLogin'] | undefined;readonly error?:string|undefined }) {
  return <main className="invite-view">
    <img className="brand-mark" src="/icons/app-icon.svg" alt="" width="88" height="88" />
    <div className="login-intro"><h1>登录家庭助手</h1><p>陪家人记录、整理和查找重要信息。</p></div>
    <form onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void onLogin?.(String(data.get('username')??''));}}>
      <label htmlFor="username">用户名</label><input id="username" name="username" autoComplete="username" required />
      <button type="submit">登录</button>
    </form>
    <p className="login-help">账号由家庭管理员创建。</p>
    {error?<p role="alert">{error}</p>:null}
  </main>;
}

function ChatHome({ model, actions, family, scale, history }: AppProps & { readonly model: PwaUiModel }) {
  const location = useLocation();
  const navigate = useNavigate();
  const managing = !!family && location.hash === '#family';
  const favorites=location.hash==='#favorites';
  const searching = !!history && (location.hash==='#history' || favorites);
  useEffect(()=>{
    if(model.session.kind==='invalid' && (location.hash==='#history' || location.hash==='#favorites')) void navigate('/',{replace:true});
  },[model.session.kind,location.hash,navigate]);
  const scrollBeforeHistory = useRef<number|null>(null);
  useLayoutEffect(()=>{
    if(!searching && scrollBeforeHistory.current!==null) {
      if(scrollBeforeHistory.current===Infinity) scrollPageToEnd();
      else window.scrollTo(0,scrollBeforeHistory.current);
      scrollBeforeHistory.current=null;
    }
  },[searching]);
  const scrollBeforeFamily = useRef(0);
  useEffect(()=>{
    if (!managing && scrollBeforeFamily.current) {
      window.scrollTo(0,scrollBeforeFamily.current);
      scrollBeforeFamily.current=0;
    }
  },[managing]);
  const [offlineDraft,setOfflineDraft]=useState(false);
  const [requestedDraft,setRequestedDraft]=useState<string>();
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
  const {messages}=model;
  const submit = (text:string) => {
    setOfflineDraft(offline);
    if(offline)return false;
    const accepted=actions?.onSend?.(text)??false;
    if(accepted)scrollPageToEnd();
    return accepted;
  };
  const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const statusLabel=offline?'离线':member.connection==='reconnecting'?'正在重连':member.connection==='session_invalid'?'登录已失效':'在线';
  return <><main className="pwa-shell" hidden={managing || searching} data-reduced-motion={reducedMotion ? 'true' : 'false'} data-font-scale={fontScale}>
    <header className="app-header">
      <div className="header-title"><div><h1>家庭助手</h1><span className={`connection-dot connection-dot--${member.connection}`} role="status" aria-label={statusLabel} /></div></div>
      <div className="header-actions">
        <AppMenu memberName={member.memberName} memberAvatarUrl={model.uiPreferences?.memberAvatar?.contentUrl}
          assistantAvatarUrl={model.uiPreferences?.assistantAvatar?.contentUrl} fontScale={fontScale}
          onFontScaleChange={value=>actions?.onFontScaleChange?.(value)}
          onAvatarChange={(target,file)=>actions?.onAvatarChange?.(target,file)}
          scale={scale} offline={offline}
          onAddAttachment={actions?.onAddAttachment} attachmentsDisabled={member.connection === 'session_invalid'}
          onHistory={view => {
            scrollBeforeHistory.current=window.scrollY;
            void navigate('#'+view,{state:{fromChat:true}});
          }}
          onMemoryManage={()=>setRequestedDraft('请帮我查看和管理我的记忆')}
          {...(family ? {onFamilyManage:()=>{
            scrollBeforeFamily.current=window.scrollY;
            void navigate('#family',{state:{fromChat:true}});
          }} : {})}
          onLogout={()=>{void actions?.onLogout?.();}} />
      </div>
    </header>
    <PrimaryStatus input={{connection:member.connection,hasUnsentMessage:offline && offlineDraft,hasSavedAgentFailure:messages.some(message=>message.delivery==='saved'&&message.assistantState==='failed'),hasSavedAttachmentFailure:Boolean(model.processingFailures?.length),hasUnsavedAttachmentFailure:Boolean(model.attachments?.some(item=>item.state==='failed'&&!item.serverId)),...(model.actionError?{actionError:model.actionError}:{})}}/>
    <ChatScreen history={history} visible={!managing && !searching} offline={offline} messages={messages} attachments={model.attachments} processingFailures={model.processingFailures} actions={actions} activity={member.connection==='online'?model.assistantActivity:member.connection==='reconnecting'&&model.assistantActivity?'reconnecting':undefined} />
    {model.memoryEditor?<dialog open aria-label="修改记忆" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();actions?.onCloseMemoryEditor?.();}}}><div className="menu-heading"><strong>修改记忆</strong><button ref={memoryEditorClose} type="button" className="icon-button" aria-label="关闭记忆编辑" onClick={actions?.onCloseMemoryEditor}>×</button></div><MemoryEditor memoryId={model.memoryEditor.id} version={model.memoryEditor.version} editMode={model.memoryEditor.editMode} summary={model.memoryEditor.summary} fields={model.memoryEditor.fields} onSave={input=>actions?.onSaveMemory?.(input)} onConversation={draft=>{setRequestedDraft(draft);actions?.onCloseMemoryEditor?.();}}/></dialog>:null}
    <ChatComposer disabled={member.connection === 'session_invalid'} requestedDraft={requestedDraft} hasFailedAttachment={model.attachments?.some(file=>file.state==="failed")} hasReadyAttachment={Boolean(model.attachments?.length)} onSend={submit} onAddAttachment={actions?.onAddAttachment} />
  </main>
    {searching && <HistoryPage key={location.hash} history={history} offline={offline}
      favorites={favorites} actions={actions} onLatest={()=>{
        scrollBeforeHistory.current=Infinity;
        if(location.state?.fromChat) void navigate(-2);
        else void navigate('/',{replace:true});
      }}/>}
    {managing && family && <FamilyPage {...family} offline={offline}/>}
  </>;
}

export function App({ model = defaultModel, actions, family, scale, history }: AppProps) {
  return (
    <Routes>
      <Route path="/" element={<ChatHome history={history} model={model} actions={actions} family={family} scale={scale} />} />
      <Route path="*" element={<main><h1>页面不存在</h1></main>} />
    </Routes>
  );
}
