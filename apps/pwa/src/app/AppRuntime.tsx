import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Static } from '@sinclair/typebox';
import { MessageViewSchema, type SessionView } from '@home-health/contracts';
import { ApiClient } from '../api/http-client';
import { createSseClient } from '../api/sse-client';
import type { AttachmentModel, ChatMessage, ConnectionState, TodoModel } from '../features/chat/types';
import { App, type PwaUiModel } from './App';
import { createPwaState } from './state';
import { enablePushNotifications } from '../api/push-notifications';

const confirmationStatus = (status: string): NonNullable<ChatMessage['confirmation']>['status'] => {
  if (status === 'confirmed' || status === 'modified') return 'approved';
  if (status === 'rejected' || status === 'expired' || status === 'superseded') return status;
  return 'pending';
};

export const messageModel = (message: Static<typeof MessageViewSchema>): ChatMessage => {
 const role: ChatMessage['role'] = message.role === 'system_event' ? 'system' : message.role as 'user' | 'assistant';
 const confirmation = message.cards?.find(card => card.kind === 'confirmation');
 return ({
  id: message.id,
  role,
  text: message.content.kind === 'text' ? message.content.text : message.content.kind === 'system_event' ? '系统状态已更新' : '附件消息',
  delivery: 'saved',
  ...(message.assistantState ? { assistantState: message.assistantState as NonNullable<ChatMessage['assistantState']> } : {}),
  ...(message.role === 'assistant' && message.assistantState === 'complete' ? { tts: { status: 'ready' as const } } : {}),
  ...(confirmation?.kind === 'confirmation' ? { confirmation: { id: confirmation.confirmation.id, summary: confirmation.confirmation.prompt, about: '当前对话', status: confirmationStatus(confirmation.confirmation.status) } } : {}),
 });
};

export const messageModels = (messages: readonly Static<typeof MessageViewSchema>[]): readonly ChatMessage[] =>
  [...messages].reverse().map(messageModel);

export function startReconnectPolling(refresh:()=>Promise<unknown>,intervalMs=3_000):()=>void{
  let running=false,stopped=false;
  const timer=globalThis.setInterval(()=>{
    if(running||stopped)return;
    running=true;
    void refresh().finally(()=>{running=false;});
  },intervalMs);
  return()=>{stopped=true;globalThis.clearInterval(timer);};
}

const withoutAttachmentError = (item: AttachmentModel): AttachmentModel => ({ id: item.id, fileName: item.fileName, state: item.state, ...(item.serverId ? { serverId: item.serverId } : {}), ...(item.file ? { file: item.file } : {}), ...(item.clientAttachmentKey ? { clientAttachmentKey: item.clientAttachmentKey } : {}) });

export function AppRuntime({ client }: { readonly client?: ApiClient }) {
  const runtimeClient = useMemo(() => client ?? new ApiClient(), [client]);
  const [session, setSession] = useState<SessionView>();
  const [connection, setConnection] = useState<ConnectionState>(navigator.onLine ? 'online' : 'offline');
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const [attachments, setAttachments] = useState<readonly AttachmentModel[]>([]);
  const [todos, setTodos] = useState<readonly TodoModel[]>([]);
  const [sessionInvalid, setSessionInvalid] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [notificationStatus,setNotificationStatus]=useState<'available'|'enabling'|'enabled'|'denied'|'unavailable'>(()=>typeof Notification==='undefined'||!('serviceWorker'in navigator)||!('PushManager'in window)?'unavailable':Notification.permission==='denied'?'denied':'available');
  const pwaState = useRef(createPwaState());
  const loadGeneration = useRef(0);
  const audioByMessage = useRef(new Map<string, HTMLAudioElement>());
  const ttsKeys = useRef(new Map<string, string>());
  const todoKeys = useRef(new Map<string, { key: string; scheduledAt?: string }>());
  const setTts = useCallback((messageId: string, status: NonNullable<ChatMessage['tts']>['status']) => setMessages(current => current.map(message => message.id === messageId ? { ...message, tts: { status } } : message)), []);

  const load = useCallback(async (active: SessionView) => {
    const generation = ++loadGeneration.current;
    runtimeClient.setCsrfToken(active.csrfToken);
    const [page, state, today] = await Promise.allSettled([runtimeClient.getMessages({ limit: 100 }), runtimeClient.getCurrentState(), runtimeClient.getTodayTodos()]);
    if (generation !== loadGeneration.current) return false;
    if (state.status === 'fulfilled') pwaState.current.applySnapshot(state.value);
    if (page.status === 'fulfilled') {
      const confirmations = new Map(pwaState.current.view().confirmations.map(item => [item.id, item]));
      setMessages(messageModels(page.value.items).map(mapped => {
        const latest = mapped.confirmation ? confirmations.get(mapped.confirmation.id) : undefined;
        return latest && mapped.confirmation ? { ...mapped, confirmation: { ...mapped.confirmation, status: confirmationStatus(latest.status) } } : mapped;
      }));
    }
    if (state.status === 'fulfilled') setAttachments(current => [...current.filter(item => item.file), ...state.value.attachments.map(item => ({ id: item.id, serverId: item.id, fileName: item.fileName, state: item.processingState === 'failed' ? 'failed' as const : 'stored' as const }))]);
    if (today.status === 'fulfilled') setTodos(today.value.items.map(item => ({ id: item.id, title: item.content, timing: item.localScheduledAt ?? item.scheduledAt, state: item.status === 'triggered' ? 'due' : item.status })) as readonly TodoModel[]);
    return state.status === 'fulfilled';
  }, [runtimeClient]);

  useEffect(() => {
    let disposed = false;
    void runtimeClient.getSession().then(active => { if (!disposed) { setSessionInvalid(false); setSession(active); void load(active); } }).catch(() => { if (!disposed) { setSession(undefined); setSessionInvalid(false); } });
    const online = () => setConnection('online'), offline = () => setConnection('offline');
    window.addEventListener('online', online); window.addEventListener('offline', offline);
    return () => { disposed = true; window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
  }, [runtimeClient, load]);

  useEffect(() => {
    if (!session) return;
    const storedCursor = localStorage.getItem('home-health:last-event-id') ?? undefined;
    const sse = createSseClient({ ...(storedCursor ? { lastEventId: storedCursor } : {}), onCursor: value => localStorage.setItem('home-health:last-event-id', value), onEvent: event => { const result = pwaState.current.applyEvent(event); if (result.applied) void load(session); }, onResyncRequired: payload => { void load(session).then(ok => { if (ok) localStorage.setItem('home-health:last-event-id', payload.watermark); else setConnection('reconnecting'); }); }, onSessionRevoked: () => { setConnection('session_invalid'); setSessionInvalid(true); }, onProtocolError: () => setConnection('reconnecting'), onTransportError:()=>setConnection('reconnecting'),onOpen:()=>setConnection(navigator.onLine?'online':'offline') });
    sse.start(); return () => sse.stop();
  }, [load, session]);

  useEffect(()=>{
    if(!session||connection!=='reconnecting')return;
    return startReconnectPolling(()=>load(session));
  },[connection,load,session]);

  const model: PwaUiModel = useMemo(() => ({ session: session ? { kind: 'active', memberName: session.memberName, connection } : sessionInvalid ? { kind: 'invalid' } : { kind: 'invite' }, messages, attachments, todos,notification:{status:notificationStatus}, ...(actionError ? { actionError } : {}) }), [actionError, attachments, connection, messages,notificationStatus, session, sessionInvalid, todos]);
  return <App model={model} actions={{
    onLogin: async (username,password) => {setActionError(undefined);try{const active=await runtimeClient.login(username,password);runtimeClient.setCsrfToken(active.csrfToken);setSessionInvalid(false);setSession(active);await load(active);}catch{setActionError('用户名或密码错误。');}},
    onLogout:async()=>{await runtimeClient.logout().catch(()=>undefined);loadGeneration.current+=1;localStorage.removeItem('home-health:last-event-id');pwaState.current=createPwaState();setSession(undefined);setSessionInvalid(false);setMessages([]);setAttachments([]);setTodos([]);setActionError(undefined);},
    onSend: async text => {
      const attachmentIds = attachments.flatMap(item => item.state === 'stored' && item.serverId ? [item.serverId] : []);
      const result = await runtimeClient.submitMessage({ schemaVersion: 1, clientMessageKey: crypto.randomUUID(), ...(text ? { text } : {}), ...(attachmentIds.length ? { attachmentIds } : {}) });
      setAttachments([]);
      setMessages(current => current.some(item => item.id === result.message.id) ? current : [...current, { id: result.message.id, role: 'user', text: result.message.originalText ?? '附件消息', delivery: 'saved' }]);
      return true;
    },
    onAddAttachment: file => {
      if (!file) return;
      const id = `local-${crypto.randomUUID()}`;
      const clientAttachmentKey = crypto.randomUUID();
      setAttachments(current => [...current, { id, fileName: file.name, file, clientAttachmentKey, state: 'uploading' }]);
      void runtimeClient.uploadAttachment(file, clientAttachmentKey).then(result => setAttachments(current => current.map(item => item.id === id ? { ...item, serverId: result.attachmentId, state: 'stored' } : item))).catch(() => setAttachments(current => current.map(item => item.id === id ? { ...item, state: 'failed', error: '上传失败' } : item)));
    },
    onRetryAttachment: id => {
      const item = attachments.find(candidate => candidate.id === id);
      if (!item?.file) return;
      setAttachments(current => current.map(candidate => candidate.id === id ? { ...withoutAttachmentError(candidate), state: 'uploading' } : candidate));
      void runtimeClient.uploadAttachment(item.file, item.clientAttachmentKey ?? crypto.randomUUID()).then(result => setAttachments(current => current.map(candidate => candidate.id === id ? { ...withoutAttachmentError(candidate), serverId: result.attachmentId, state: 'stored' } : candidate))).catch(() => setAttachments(current => current.map(candidate => candidate.id === id ? { ...candidate, state: 'failed', error: '上传失败' } : candidate)));
    },
    onRemoveAttachment: id => setAttachments(current => current.filter(item => item.id !== id)),
    onEnableNotifications:async()=>{setActionError(undefined);setNotificationStatus('enabling');try{const result=await enablePushNotifications({requestPermission:()=>Notification.requestPermission(),getRegistration:async()=>await navigator.serviceWorker.register('/service-worker.js',{scope:'/'}),getPublicKey:async()=>(await runtimeClient.getPushConfig()).publicKey,saveSubscription:async value=>{await runtimeClient.savePushSubscription(value);}});setNotificationStatus(result);}catch(error){setNotificationStatus('available');const message=error instanceof Error?error.message:'';const stage=message.includes('service_worker')?'服务工作线程':message.includes('public_key')?'推送配置':message.includes('browser_subscription')?'浏览器推送服务':message.includes('server_save')?'服务器保存':'浏览器';const errorName=message.match(/:([A-Za-z]+Error)$/)?.[1];setActionError(`通知暂时无法开启（${stage}${errorName?`：${errorName}`:''}），今日待办仍可正常使用。`);}},
    onConfirm: (id, decision) => { setActionError(undefined); void runtimeClient.resolveConfirmation(id, crypto.randomUUID(), decision).then(() => session && load(session)).catch(() => setActionError('确认操作未完成，请重试。')); },
    onTodoAction: (id, action) => {
      setActionError(undefined);
      const keyId = `${id}:${action}`;
      const intent = todoKeys.current.get(keyId) ?? { key: crypto.randomUUID(), ...(action === 'snooze' ? { scheduledAt: new Date(Date.now() + 10 * 60_000).toISOString() } : {}) };
      todoKeys.current.set(keyId, intent);
      const request = action === 'complete'
        ? runtimeClient.completeReminder(id, intent.key)
        : runtimeClient.snoozeReminder(id, intent.key, intent.scheduledAt!);
      void request.then(() => { todoKeys.current.delete(keyId); return session && load(session); }).catch(() => setActionError('待办操作未完成，请重试。'));
    },
    onTtsAction: (messageId, action) => {
      if (action === 'request') {
        const existingAudio = audioByMessage.current.get(messageId);
        if (existingAudio) { void existingAudio.play().then(() => setTts(messageId, 'playing')).catch(() => setTts(messageId, 'failed')); return; }
        const key = ttsKeys.current.get(messageId) ?? crypto.randomUUID();
        ttsKeys.current.set(messageId, key);
        setTts(messageId, 'generating');
        const poll = async (remaining = 30): Promise<void> => {
          try {
            const result = await runtimeClient.requestTts(messageId, key);
            if (result.status === 'failed') { ttsKeys.current.delete(messageId); setTts(messageId, 'failed'); return; }
            if (result.status !== 'completed') {
              if (remaining <= 0) { setTts(messageId, 'failed'); return; }
              window.setTimeout(() => void poll(remaining - 1), 3_000);
              return;
            }
            const audio = new Audio(`/api/v1/messages/${encodeURIComponent(messageId)}/tts/audio`);
            audio.dataset.messageId = messageId;
            audio.addEventListener('ended', () => setTts(messageId, 'ready'), { once: true });
            audio.addEventListener('error', () => setTts(messageId, 'failed'), { once: true });
            audioByMessage.current.set(messageId, audio);
            setTts(messageId, 'ready');
          } catch { setTts(messageId, 'failed'); }
        };
        void poll();
        return;
      }
      const audio = audioByMessage.current.get(messageId);
      if (action === 'pause' && audio) { audio.pause(); setTts(messageId, 'paused'); }
      if (action === 'resume' && audio) { void audio.play().then(() => setTts(messageId, 'playing')).catch(() => setTts(messageId, 'failed')); }
      if (action === 'stop' && audio) { audio.pause(); audio.currentTime = 0; setTts(messageId, 'ready'); }
    },
  }} />;
}
