import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Static } from '@sinclair/typebox';
import { MessageViewSchema, SafeError, type SessionView, type UiPreferencesView } from '@home-health/contracts';
import { ApiClient } from '../api/http-client';
import { createSseClient } from '../api/sse-client';
import type { AttachmentModel, ChatMessage, ConnectionState } from '../features/chat/types';
import { App, type PwaUiModel } from './App';
import {createReplyActivityTracker} from './reply-activity';
import { createPwaState } from './state';
import { cropAvatarImageBlob } from '../features/settings/AvatarEditor';
import type { MemoryView } from '../api/schemas';

const defaultUiPreferences=():UiPreferencesView=>({memberAvatar:null,assistantAvatar:null,fontScale:'system',version:1});

export async function commitAvatarUpload(previous: UiPreferencesView, upload: Promise<UiPreferencesView>): Promise<UiPreferencesView> {
  void previous;
  return upload;
}

export async function commitMemoryUpdate(update:Promise<MemoryView>,refresh:()=>Promise<MemoryView>):Promise<{view:MemoryView;conflicted:boolean}>{try{return{view:await update,conflicted:false};}catch(error){if(error instanceof SafeError&&error.code==='STATE_CONFLICT')return{view:await refresh(),conflicted:true};throw error;}}

const confirmationStatus = (status: string): NonNullable<ChatMessage['confirmation']>['status'] => {
  if (status === 'confirmed' || status === 'modified') return 'approved';
  if (status === 'rejected' || status === 'expired' || status === 'superseded') return status;
  return 'pending';
};
const memoryStatus=(status:string):NonNullable<ChatMessage['memory']>['status']=>status==='withdrawn'?'retracted':status==='pending'||status==='rejected'||status==='superseded'?status:'active';

export const messageModel = (message: Static<typeof MessageViewSchema>): ChatMessage => {
 const role: ChatMessage['role'] = message.role === 'system_event' ? 'system' : message.role as 'user' | 'assistant';
 const confirmation = message.cards?.find(card => card.kind === 'confirmation');
 const memory=message.cards?.find(card=>card.kind==='memory');
 const attachmentText=message.attachments.filter(item=>item.mediaType.startsWith('audio/')&&item.extractedText).map(item=>`语音转写：${item.extractedText}${item.extractionTruncated?'（内容过长，已截断）':''}`).join('\n');
 return ({
  id: message.id,
  role,
  createdAt:message.createdAt,
  text: message.content.kind === 'text' ? message.content.text : message.content.kind === 'system_event' ? '系统状态已更新' : attachmentText,
  attachments: message.attachments.map(({id,fileName,mediaType})=>({id,fileName,mediaType})),
  delivery: 'saved',
  ...(message.assistantState ? { assistantState: message.assistantState as NonNullable<ChatMessage['assistantState']> } : {}),
  ...(message.role === 'assistant' && message.assistantState === 'complete' ? { tts: { status: 'ready' as const } } : {}),
  ...(confirmation?.kind === 'confirmation' ? { confirmation: { id: confirmation.confirmation.id, summary: confirmation.confirmation.summary, about: confirmation.confirmation.about, editFields: confirmation.confirmation.editFields, status: confirmationStatus(confirmation.confirmation.status) } } : {}),
  ...(memory?.kind==='memory'?{memory:{id:memory.memory.id,summary:memory.memory.summary,about:memory.memory.about,status:memoryStatus(memory.memory.status)}}:{}),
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

export function startConnectivityPolling(
  probe: () => Promise<boolean>,
  onReachability: (reachable: boolean) => void,
  intervalMs = 3_000,
): () => void {
  let running = false, stopped = false;
  const timer = globalThis.setInterval(() => {
    if (running || stopped) return;
    running = true;
    void probe().then(reachable => { if (!stopped) onReachability(reachable); })
      .finally(() => { running = false; });
  }, intervalMs);
  return () => { stopped = true; globalThis.clearInterval(timer); };
}

export const connectionAfterNetworkChange=(online:boolean):ConnectionState=>online?'reconnecting':'offline';

const withoutAttachmentError = (item: AttachmentModel): AttachmentModel => ({ id: item.id, fileName: item.fileName, state: item.state, ...(item.mediaType ? {mediaType:item.mediaType} : {}), ...(item.serverId ? { serverId: item.serverId } : {}), ...(item.file ? { file: item.file } : {}), ...(item.clientAttachmentKey ? { clientAttachmentKey: item.clientAttachmentKey } : {}) });

export function reconcileAttachments(current:readonly AttachmentModel[],server:readonly AttachmentModel[],committedIds:ReadonlySet<string>):readonly AttachmentModel[]{
  const authoritative=new Set([...committedIds,...server.flatMap(item=>item.serverId?[item.serverId]:[])]);
  return[...current.filter(item=>item.file&&(!item.serverId||!authoritative.has(item.serverId))),...server];
}

export async function startTtsAudio(audio:HTMLAudioElement,onStatus:(status:NonNullable<ChatMessage['tts']>['status'])=>void):Promise<void>{
  audio.addEventListener('ended',()=>onStatus('ready'));
  audio.addEventListener('error',()=>onStatus('failed'));
  await audio.play();
  onStatus('playing');
}

export function AppRuntime({ client }: { readonly client?: ApiClient }) {
  const runtimeClient = useMemo(() => client ?? new ApiClient(), [client]);
  const [session, setSession] = useState<SessionView>();
  const [connection, setConnection] = useState<ConnectionState>(navigator.onLine ? 'online' : 'offline');
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const [attachments, setAttachments] = useState<readonly AttachmentModel[]>([]);
  const [sessionInvalid, setSessionInvalid] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [assistantActivity,setAssistantActivity]=useState<PwaUiModel['assistantActivity']>();
  const [uiPreferences, setUiPreferences] = useState<UiPreferencesView>(defaultUiPreferences);
  const [memoryEditor,setMemoryEditor]=useState<MemoryView>();
  const [identityEpoch,setIdentityEpoch]=useState(0);
  const [sseGeneration, setSseGeneration] = useState(0);
  const pwaState = useRef(createPwaState());
  const reachable = useRef(navigator.onLine);
  const loadGeneration = useRef(0);
  const sessionGeneration=useRef(0);
  const processingVersion=useRef<string | undefined>(undefined);
  const replyActivity=useRef(createReplyActivityTracker());
  const confirmationKeys=useRef(new Map<string,string>());
  const confirmationRequests=useRef(new Map<string,{operation:string;promise:Promise<boolean>}>());
  const confirmedOperations=useRef(new Set<string>());
  const audioByMessage = useRef(new Map<string, HTMLAudioElement>());
  const ttsKeys = useRef(new Map<string, string>());
  const setTts = useCallback((messageId: string, status: NonNullable<ChatMessage['tts']>['status']) => setMessages(current => current.map(message => message.id === messageId ? { ...message, tts: { status } } : message)), []);

  const load = useCallback(async (active: SessionView) => {
    const generation = ++loadGeneration.current;
    runtimeClient.setCsrfToken(active.csrfToken);
    const [page, state, preferences] = await Promise.allSettled([runtimeClient.getMessages({ limit: 100 }), runtimeClient.getCurrentState(), runtimeClient.getUiPreferences()]);
    if (generation !== loadGeneration.current) return false;
    if(state.status==='fulfilled'){
      const version=state.value.conversation.processingVersion;
      if(processingVersion.current!==undefined&&BigInt(version)<BigInt(processingVersion.current))return false;
      processingVersion.current=version;
    }
    if(page.status==='fulfilled')replyActivity.current.visibleReplies(page.value.items.flatMap(item=>item.runId&&item.role==='assistant'&&item.assistantState==='complete'?[item.runId]:[]));
    if(state.status==='fulfilled'){
      setAssistantActivity(replyActivity.current.snapshot(state.value.activeRuns,state.value.conversation.processingVersion));
      const pending=replyActivity.current.pendingRunId();
      if(pending&&!state.value.activeRuns.some(run=>run.id===pending)){
        // Active-only snapshots omit completed runs; verify the tracked run instead of blinking off.
        void runtimeClient.getRun(pending).then(run=>{
          if(generation!==loadGeneration.current)return;
          replyActivity.current.accept(run);setAssistantActivity(replyActivity.current.value());
        }).catch(()=>undefined);
      }
    }
    if (state.status === 'fulfilled') pwaState.current.applySnapshot(state.value);
    if (preferences.status === 'fulfilled') setUiPreferences(preferences.value);
    if (page.status === 'fulfilled') {
      setAssistantActivity(replyActivity.current.value());
      const confirmations = new Map(pwaState.current.view().confirmations.map(item => [item.id, item]));
      setMessages(messageModels(page.value.items).map(mapped => {
        const latest = mapped.confirmation ? confirmations.get(mapped.confirmation.id) : undefined;
        return latest && mapped.confirmation ? { ...mapped, confirmation: { ...mapped.confirmation, status: confirmationStatus(latest.status) } } : mapped;
      }));
    }
    if (state.status === 'fulfilled') {
      const serverAttachments=state.value.attachments.map(item => ({ id: item.id, serverId: item.id, fileName: item.fileName, mediaType:item.mediaType, state: item.processingState === 'failed' ? 'failed' as const : 'stored' as const, ...(item.processingState==='failed'?{error:'原件已保存，处理失败'}:{}) }));
      const committedIds=new Set(page.status==='fulfilled'?page.value.items.flatMap(message=>message.attachments.map(attachment=>attachment.id)):[]);
      setAttachments(current=>reconcileAttachments(current,serverAttachments,committedIds));
    }
    return state.status === 'fulfilled';
  }, [runtimeClient]);

  useEffect(() => {
    let disposed = false;
    const generation=sessionGeneration.current;
    void runtimeClient.getSession().then(active => { if (!disposed&&generation===sessionGeneration.current) { setSessionInvalid(false); setSession(active); setIdentityEpoch(current=>current+1); void load(active); } }).catch(() => { if (!disposed&&generation===sessionGeneration.current) { setSession(undefined); setSessionInvalid(false); } });
    const online = () => setConnection(connectionAfterNetworkChange(true)), offline = () => { reachable.current = false; setConnection(connectionAfterNetworkChange(false)); };
    window.addEventListener('online', online); window.addEventListener('offline', offline);
    return () => { disposed = true; window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
  }, [runtimeClient, load]);

  useEffect(() => {
    if (!session) return;
    const storedCursor = localStorage.getItem('home-health:last-event-id') ?? undefined;
    const sse = createSseClient({ ...(storedCursor ? { lastEventId: storedCursor } : {}), onCursor: value => localStorage.setItem('home-health:last-event-id', value), onEvent: event => { const result = pwaState.current.applyEvent(event); if (result.applied) {
      if(event.eventType==='agent_run_progress')setAssistantActivity(replyActivity.current.progress(event.payload.runId,event.payload.status,event.entityVersion));
      void load(session);
    } }, onResyncRequired: payload => { void load(session).then(ok => { if (ok) localStorage.setItem('home-health:last-event-id', payload.watermark); else setConnection('reconnecting'); }); }, onSessionRevoked: () => { setConnection('session_invalid'); setSessionInvalid(true); }, onProtocolError: () => setConnection('reconnecting'), onTransportError:()=>setConnection('reconnecting'),onOpen:()=>setConnection(navigator.onLine?'online':'offline') });
    sse.start(); return () => sse.stop();
  }, [load, session, sseGeneration]);

  useEffect(() => {
    if (!session) return;
    return startConnectivityPolling(
      () => runtimeClient.isReachable(),
      isReachable => {
        const restored = isReachable && !reachable.current;
        reachable.current = isReachable;
        if (restored) setSseGeneration(current => current + 1);
        setConnection(current => isReachable
          ? current === 'offline' || current === 'reconnecting' ? 'online' : current
          : current === 'session_invalid' ? current : 'offline');
      },
    );
  }, [runtimeClient, session]);

  useEffect(()=>{
    if(!session)return;
    return startReconnectPolling(()=>load(session),10_000);
  },[load,session]);

  const submitConfirmation=(id:string,decision:'approve'|'reject'|'modify',fields?:{value:number}):Promise<boolean>=>{
    const operation=JSON.stringify([id,decision,fields??null]);
    const inFlight=confirmationRequests.current.get(id);
    if(inFlight)return inFlight.operation===operation?inFlight.promise:Promise.resolve(false);
    if(confirmedOperations.current.has(operation))return Promise.resolve(true);
    const identity=sessionGeneration.current;
    const key=confirmationKeys.current.get(operation)??crypto.randomUUID();
    confirmationKeys.current.set(operation,key);setActionError(undefined);
    const promise=Promise.resolve().then(async()=>{
      try{
        if(identity!==sessionGeneration.current)return false;
        if(decision==='modify')await runtimeClient.modifyConfirmation(id,key,fields!);
        else await runtimeClient.resolveConfirmation(id,key,decision);
        if(identity!==sessionGeneration.current)return false;
        confirmedOperations.current.add(operation);
        setMessages(current=>current.map(message=>message.confirmation?.id===id?{...message,confirmation:{...message.confirmation,status:decision==='reject'?'rejected':decision==='modify'?'modified':'approved'}}:message));
        if(session)await load(session);
        return true;
      }catch{if(identity===sessionGeneration.current)setActionError('确认操作未完成，请重试。');return false;}
      finally{if(identity===sessionGeneration.current)confirmationRequests.current.delete(id);}
    });
    confirmationRequests.current.set(id,{operation,promise});return promise;
  };
  const model: PwaUiModel = useMemo(() => ({ session: session ? { kind: 'active', memberName: session.memberName, connection } : sessionInvalid ? { kind: 'invalid' } : { kind: 'invite' }, messages, attachments, todos: [], uiPreferences, ...(assistantActivity?{assistantActivity}:{}), ...(memoryEditor?{memoryEditor}:{}), ...(actionError ? { actionError } : {}) }), [actionError, assistantActivity, attachments, connection, memoryEditor, messages, session, sessionInvalid, uiPreferences]);
  return <App key={identityEpoch} model={model} actions={{
    onLogin: async (username) => {const generation=++sessionGeneration.current;loadGeneration.current+=1;processingVersion.current=undefined;replyActivity.current.reset();confirmationKeys.current.clear();confirmationRequests.current.clear();confirmedOperations.current.clear();setAssistantActivity(undefined);setActionError(undefined);setMemoryEditor(undefined);setUiPreferences(defaultUiPreferences());try{const active=await runtimeClient.login(username);if(generation!==sessionGeneration.current)return;runtimeClient.setCsrfToken(active.csrfToken);setSessionInvalid(false);setSession(active);setIdentityEpoch(current=>current+1);await load(active);}catch{if(generation===sessionGeneration.current)setActionError('无法登录，请检查用户名或稍后重试。');}},
    onLogout:async()=>{sessionGeneration.current+=1;loadGeneration.current+=1;processingVersion.current=undefined;replyActivity.current.reset();confirmationKeys.current.clear();confirmationRequests.current.clear();confirmedOperations.current.clear();localStorage.removeItem('home-health:last-event-id');pwaState.current=createPwaState();for(const audio of audioByMessage.current.values())audio.pause();audioByMessage.current.clear();ttsKeys.current.clear();setSession(undefined);setSessionInvalid(false);setMessages([]);setAttachments([]);setMemoryEditor(undefined);setUiPreferences(defaultUiPreferences());setActionError(undefined);setAssistantActivity(undefined);setIdentityEpoch(current=>current+1);await runtimeClient.logout().catch(()=>undefined);},
    onSend: async (text,clientMessageKey) => {
      const identity=sessionGeneration.current;
      const sendKey=clientMessageKey??crypto.randomUUID();
      replyActivity.current.beginSend(sendKey);setAssistantActivity(replyActivity.current.value());
      try {
      const attachmentIds = attachments.flatMap(item => item.state === 'stored' && item.serverId ? [item.serverId] : []);
      const result = await runtimeClient.submitMessage({ schemaVersion: 1, clientMessageKey: sendKey, ...(text ? { text } : {}), ...(attachmentIds.length ? { attachmentIds } : {}) });
      if(identity!==sessionGeneration.current)return false;
      if(processingVersion.current===undefined||BigInt(result.run.processingVersion)>=BigInt(processingVersion.current)){
        processingVersion.current=result.run.processingVersion;
        replyActivity.current.accept(result.run);setAssistantActivity(replyActivity.current.value());
      }
      setAttachments([]);
      setMessages(current => current.some(item => item.id === result.message.id) ? current : [...current, { id: result.message.id, role: 'user', text: result.message.originalText ?? '', attachments: attachments.filter(item=>item.serverId&&attachmentIds.includes(item.serverId)).map(item=>({id:item.serverId!,fileName:item.fileName,mediaType:item.mediaType??item.file?.type??'application/octet-stream'})), delivery: 'saved' }]);
      return true;
      } finally {if(identity===sessionGeneration.current){replyActivity.current.endSend(sendKey);setAssistantActivity(replyActivity.current.value());}}
    },
    onAddAttachment: file => {
      if (!file) return;
      const id = `local-${crypto.randomUUID()}`;
      const clientAttachmentKey = crypto.randomUUID();
      setAttachments(current => [...current, { id, fileName: file.name, file, clientAttachmentKey, state: 'uploading' }]);
      void runtimeClient.uploadAttachment(file, clientAttachmentKey).then(result => setAttachments(current => current.map(item => item.id === id ? { ...item, serverId: result.attachmentId, mediaType:result.mediaType, state: 'stored' } : item))).catch(() => setAttachments(current => current.map(item => item.id === id ? { ...item, state: 'failed', error: '上传失败' } : item)));
    },
    onRetryAttachment: id => {
      const item = attachments.find(candidate => candidate.id === id);
      if (!item?.file) return;
      setAttachments(current => current.map(candidate => candidate.id === id ? { ...withoutAttachmentError(candidate), state: 'uploading' } : candidate));
      void runtimeClient.uploadAttachment(item.file, item.clientAttachmentKey ?? crypto.randomUUID()).then(result => setAttachments(current => current.map(candidate => candidate.id === id ? { ...withoutAttachmentError(candidate), serverId: result.attachmentId, mediaType:result.mediaType, state: 'stored' } : candidate))).catch(() => setAttachments(current => current.map(candidate => candidate.id === id ? { ...candidate, state: 'failed', error: '上传失败' } : candidate)));
    },
    onRemoveAttachment: id => setAttachments(current => current.filter(item => item.id !== id)),
    onFontScaleChange: value => { const generation=sessionGeneration.current;setActionError(undefined); void runtimeClient.updateUiPreferences({ schemaVersion: 1, fontScale: value, expectedVersion: uiPreferences.version }).then(result=>{if(generation===sessionGeneration.current)setUiPreferences(result);}).catch(() => {if(generation===sessionGeneration.current)setActionError('字体大小未能保存，请重试。');}); },
    onAvatarChange: (target,file) => { const generation=sessionGeneration.current;setActionError(undefined); void cropAvatarImageBlob(file).then(blob => commitAvatarUpload(uiPreferences, runtimeClient.uploadAvatar(target, blob, uiPreferences.version))).then(result=>{if(generation===sessionGeneration.current)setUiPreferences(result);}).catch(() => {if(generation===sessionGeneration.current)setActionError('头像上传失败，已保留原头像。');}); },
    onConfirm: (id,decision)=>submitConfirmation(id,decision),
    onModifyConfirmation:(id,fields)=>{const value=Number(fields.value);if(!fields.value.trim()||!Number.isFinite(value))return false;return submitConfirmation(id,'modify',{value});},
    onEditMemory:id=>{const generation=sessionGeneration.current;setActionError(undefined);void runtimeClient.getMemory(id).then(result=>{if(generation===sessionGeneration.current)setMemoryEditor(result);}).catch(()=>{if(generation===sessionGeneration.current)setActionError('记忆暂时无法打开，请重试。');});},
    onCloseMemoryEditor:()=>setMemoryEditor(undefined),
    onSaveMemory:input=>{setActionError(undefined);void commitMemoryUpdate(runtimeClient.updateMemory(input.memoryId,{schemaVersion:1,expectedVersion:input.expectedVersion,fields:input.fields,reason:input.reason,clientActionKey:crypto.randomUUID()}),()=>runtimeClient.getMemory(input.memoryId)).then(result=>{setMemoryEditor(result.view);if(result.conflicted)setActionError('这条记忆已经变化，已刷新为最新版本，请重新确认。');else{setMemoryEditor(undefined);if(session)void load(session);}}).catch(()=>setActionError('记忆修改未能保存，请重试。'));},
    onRetractMemory:id=>{setActionError(undefined);void runtimeClient.getMemory(id).then(view=>runtimeClient.retractMemory(id,{schemaVersion:1,expectedVersion:view.version,reason:'用户从记忆卡片撤回',clientActionKey:crypto.randomUUID()})).then(()=>{setMemoryEditor(undefined);if(session)return load(session);}).catch(()=>setActionError('记忆撤回未完成，请重试。'));},
    onTtsAction: (messageId, action) => {
      if (action === 'request') {
        const existingAudio = audioByMessage.current.get(messageId);
        if (existingAudio) { void existingAudio.play().then(() => setTts(messageId, 'playing')).catch(() => setTts(messageId, 'failed')); return; }
        const key = ttsKeys.current.get(messageId) ?? crypto.randomUUID();
        ttsKeys.current.set(messageId, key);
        setTts(messageId, 'preparing');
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
            audioByMessage.current.set(messageId, audio);
            await startTtsAudio(audio,status=>setTts(messageId,status));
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
