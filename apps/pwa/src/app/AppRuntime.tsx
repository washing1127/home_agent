import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Static } from '@sinclair/typebox';
import { MessageViewSchema, SafeError, type SessionView, type UiPreferencesView } from '@home-health/contracts';
import {PAGE_SIZE, mergeLatest, prependOlder, type HistoryAccess, type MessageWindow} from '../features/history/pages';
import {useFavorites} from '../features/history/useFavorites';
import { Outbox } from './Outbox';
import { ApiClient } from '../api/http-client';
import { createScaleApi } from '../features/scale/api';
import { createFamilyApi } from '../features/family/api';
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

export async function startTtsAudio(audio:HTMLAudioElement,onStatus:(status:NonNullable<ChatMessage['tts']>['status'])=>void):Promise<void>{
  audio.addEventListener('ended',()=>onStatus('ready'));
  audio.addEventListener('error',()=>onStatus('failed'));
  await audio.play();
  onStatus('playing');
}

export function AppRuntime({ client }: { readonly client?: ApiClient }) {
  const runtimeClient = useMemo(() => client ?? new ApiClient(), [client]);
  const scaleApi = useMemo(() => createScaleApi(runtimeClient), [runtimeClient]);
  const familyApi = useMemo(() => createFamilyApi(runtimeClient), [runtimeClient]);
  const [session, setSession] = useState<SessionView>();
  const [connection, setConnection] = useState<ConnectionState>(navigator.onLine ? 'online' : 'offline');
  const [timeline,setTimeline] = useState<MessageWindow>({messages:[],cursor:undefined});
  const messages=timeline.messages;
  const setMessages=useCallback((update:(current:readonly ChatMessage[])=>readonly ChatMessage[])=>{
    setTimeline(previous=>({...previous,messages:update(previous.messages)}));
  },[]);
  const [processingFailures, setProcessingFailures] = useState<readonly AttachmentModel[]>([]);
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
  const [playback,setPlayback]=useState(new Map<string,NonNullable<ChatMessage['tts']>>());
  const favorites=useFavorites(runtimeClient,connection==='offline',()=>clearSession(true));

  const savedDuringLoad = useRef<ChatMessage[]>([]);
  const resetSession=useCallback((invalid:boolean)=>{
    sessionGeneration.current++;
    processingVersion.current=undefined;
    replyActivity.current.reset();
    setAssistantActivity(undefined);
    confirmationKeys.current.clear();
    confirmationRequests.current.clear();
    confirmedOperations.current.clear();
    loadGeneration.current++;
    savedDuringLoad.current = [];
    localStorage.removeItem('home-health:last-event-id');
    pwaState.current=createPwaState();
    for(const audio of audioByMessage.current.values())audio.pause();
    audioByMessage.current.clear();
    ttsKeys.current.clear();
    setPlayback(new Map());
    favorites.reset();
    setSession(undefined);
    setSessionInvalid(invalid);
    setTimeline({messages:[],cursor:undefined});
    setProcessingFailures([]);
    setMemoryEditor(undefined);
    setUiPreferences(defaultUiPreferences());
    setActionError(undefined);
    setIdentityEpoch(current=>current+1);
  },[]);

  const outbox = useMemo(()=>new Outbox(
    (file,key,signal)=>runtimeClient.uploadAttachment(file,key,signal),
    async (input, signal) => {
      const identity = sessionGeneration.current;
      const key = input.clientMessageKey;
      replyActivity.current.beginSend(key);
      setAssistantActivity(replyActivity.current.value());
      try {
        const result = await runtimeClient.submitMessage(input, signal);
        if (!signal.aborted && identity === sessionGeneration.current &&
            (processingVersion.current === undefined || BigInt(result.run.processingVersion) >= BigInt(processingVersion.current))) {
          processingVersion.current = result.run.processingVersion;
          replyActivity.current.accept(result.run);
        }
        return result;
      } finally {
        if (identity === sessionGeneration.current) {
          replyActivity.current.endSend(key);
          setAssistantActivity(replyActivity.current.value());
        }
      }
    },
    saved => {
      savedDuringLoad.current.push(saved);
      setMessages(current => current.some(item => item.id === saved.id) ? current : [...current, saved]);
    },
    () => resetSession(true),
  ),[runtimeClient, resetSession]);
  const {draft, pending}=useSyncExternalStore(outbox.subscribe,outbox.snapshot);
  useEffect(()=>()=>outbox.clear(),[outbox]);
  useEffect(()=>{
    if(!pending.length && !draft.length)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true;};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[pending.length,draft.length]);

  const clearSession = useCallback((invalid: boolean) => {
    outbox.clear();
    resetSession(invalid);
  }, [outbox, resetSession]);

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    const started=favorites.revision.current;
    savedDuringLoad.current = [];
    const [page, state, preferences] = await Promise.allSettled([runtimeClient.getMessages({ limit: PAGE_SIZE, favorites:true }), runtimeClient.getCurrentState(), runtimeClient.getUiPreferences()]);
    if (generation !== loadGeneration.current) return false;
    if ([page, state, preferences].some(result => result.status === 'rejected'
        && result.reason instanceof SafeError && result.reason.code === 'AUTH_SESSION_INVALID')) {
      clearSession(true);
      return false;
    }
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
      favorites.receive(page.value.items,started);
      const history = messageModels(page.value.items);
      // A GET started before the send may not contain an already acknowledged message.
      const incoming = [...history, ...savedDuringLoad.current.filter(saved => !history.some(item => item.id === saved.id))];
      outbox.reconcile(new Set(page.value.items.flatMap(message => message.attachments.map(file => file.id))));
      const refreshed = incoming.map(mapped => {
        const latest = mapped.confirmation ? confirmations.get(mapped.confirmation.id) : undefined;
        return latest && mapped.confirmation ? { ...mapped, confirmation: { ...mapped.confirmation, status: confirmationStatus(latest.status) } } : mapped;
      });
      const cursor=page.value.hasMore ? page.value.nextCursor : undefined;
      setTimeline(previous=>mergeLatest(previous,{messages:refreshed,cursor}));
    }
    // Snapshot attachments already belong to messages. Never put them in the composer.
    if(state.status==='fulfilled')setProcessingFailures(state.value.attachments
      .filter(item=>item.processingState==='failed')
      .map(item=>({id:item.id,serverId:item.id,fileName:item.fileName,state:'failed',error:'原件已保存，处理失败'})));
    return state.status === 'fulfilled';
  }, [runtimeClient,outbox,clearSession]);

  useEffect(() => {
    let disposed = false;
    const generation=sessionGeneration.current;
    void runtimeClient.getSession().then(active => { if (!disposed&&generation===sessionGeneration.current) { runtimeClient.setCsrfToken(active.csrfToken); setSessionInvalid(false); setSession(active); setIdentityEpoch(current=>current+1); void load(); } }).catch(() => { if (!disposed&&generation===sessionGeneration.current) { setSession(undefined); setSessionInvalid(false); } });
    const online = () => setConnection(connectionAfterNetworkChange(true)), offline = () => { reachable.current = false; setConnection(connectionAfterNetworkChange(false)); };
    window.addEventListener('online', online); window.addEventListener('offline', offline);
    return () => { disposed = true; window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
  }, [runtimeClient, load]);

  useEffect(() => {
    if (!session) return;
    const storedCursor = localStorage.getItem('home-health:last-event-id') ?? undefined;
    const sse = createSseClient({ ...(storedCursor ? { lastEventId: storedCursor } : {}), onCursor: value => localStorage.setItem('home-health:last-event-id', value), onEvent: event => { const result = pwaState.current.applyEvent(event); if (result.applied) {
      if(event.eventType==='agent_run_progress')setAssistantActivity(replyActivity.current.progress(event.payload.runId,event.payload.status,event.entityVersion));
      void load();
    } }, onResyncRequired: payload => { void load().then(ok => { if (ok) localStorage.setItem('home-health:last-event-id', payload.watermark); else setConnection('reconnecting'); }); }, onSessionRevoked: () => clearSession(true), onProtocolError: () => setConnection('reconnecting'), onTransportError:()=>setConnection('reconnecting'),onOpen:()=>setConnection(navigator.onLine?'online':'offline') });
    sse.start(); return () => sse.stop();
  }, [load, session, sseGeneration, clearSession]);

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
    return startReconnectPolling(()=>load(),10_000);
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
        if(session)await load();
        return true;
      }catch{if(identity===sessionGeneration.current)setActionError('确认操作未完成，请重试。');return false;}
      finally{if(identity===sessionGeneration.current)confirmationRequests.current.delete(id);}
    });
    confirmationRequests.current.set(id,{operation,promise});return promise;
  };
  const model: PwaUiModel = useMemo(() => ({ session: session ? { kind: 'active', memberName: session.memberName, connection } : sessionInvalid ? { kind: 'invalid' } : { kind: 'invite' }, messages:[...messages,...pending], attachments:draft, processingFailures, todos: [], uiPreferences, ...(assistantActivity?{assistantActivity}:{}), ...(memoryEditor?{memoryEditor}:{}), ...(actionError ? { actionError } : {}) }), [actionError, assistantActivity, draft, pending, processingFailures, connection, memoryEditor, messages, session, sessionInvalid, uiPreferences]);
  const generation = sessionGeneration.current;
  const history:HistoryAccess = {
    cursor:timeline.cursor,
    async context(messageId,direction,signal) {
      const started=favorites.revision.current;
      try {
        const result=await runtimeClient.getMessageContext({messageId,direction},
          AbortSignal.any([signal,AbortSignal.timeout(15000)]));
        if(signal.aborted || generation!==sessionGeneration.current) throw new DOMException('Cancelled','AbortError');
        favorites.receive(result.items,started);
        return {messages:result.items.map(messageModel),hasOlder:result.hasOlder,hasNewer:result.hasNewer};
      } catch(error) {
        if (!signal.aborted && generation===sessionGeneration.current &&
            error instanceof SafeError && error.code==='AUTH_SESSION_INVALID') clearSession(true);
        throw error;
      }
    },
    async list(filter,cursor,signal) {
      const started=favorites.revision.current;
      const options={limit:PAGE_SIZE,...(cursor ? {cursor} : {})};
      try {
        const abort=AbortSignal.any([signal,AbortSignal.timeout(15_000)]);
        const page = filter.query || filter.from || filter.favoritesOnly
          ? await runtimeClient.searchMessages({...filter,...options},abort)
          : await runtimeClient.getMessages({...options,favorites:true},abort);
        if(signal.aborted || generation!==sessionGeneration.current) throw new DOMException('Cancelled','AbortError');
        favorites.receive(page.items,started);
        return {messages:page.items.map(messageModel),cursor:page.hasMore ? page.nextCursor : undefined};
      } catch(error) {
        if (!signal.aborted && generation===sessionGeneration.current &&
            error instanceof SafeError && error.code==='AUTH_SESSION_INVALID') clearSession(true);
        throw error;
      }
    },
    async older(cursor,signal) {
      const page=await history.list({},cursor,signal);
      if (generation!==sessionGeneration.current || signal.aborted) return;
      const older={...page,messages:[...page.messages].reverse()};
      setTimeline(current=>prependOlder(current,cursor,older));
    },
  };
  return <App key={identityEpoch} model={model} history={session ? history : undefined} scale={session ? {
    api:scaleApi,
    onExpired:()=>{ if (generation===sessionGeneration.current) clearSession(true); },
  } : undefined} family={session?.features?.includes('family_admin') ? {
    api:familyApi, timezone:session.timezone,
    onDenied:expired=>{
      if (generation!==sessionGeneration.current) return;
      if (expired) return clearSession(true);
      setSession({...session,features:session.features.filter(f=>f!=='family_admin')});
      setActionError('当前账号没有家庭管理权限。');
    },
    onSelfChange:(name,avatarChanged)=>{
      if (generation!==sessionGeneration.current) return;
      if (name!==session.memberName) setSession({...session,memberName:name});
      if (avatarChanged) void load();
    },
  } : undefined} actions={{
    favorites:favorites.controls, playback,
    onLogin: async (username) => {const generation=++sessionGeneration.current;loadGeneration.current+=1;processingVersion.current=undefined;replyActivity.current.reset();confirmationKeys.current.clear();confirmationRequests.current.clear();confirmedOperations.current.clear();setAssistantActivity(undefined);setActionError(undefined);setMemoryEditor(undefined);setUiPreferences(defaultUiPreferences());try{const active=await runtimeClient.login(username);if(generation!==sessionGeneration.current)return;runtimeClient.setCsrfToken(active.csrfToken);setSessionInvalid(false);setSession(active);setIdentityEpoch(current=>current+1);await load();}catch{if(generation===sessionGeneration.current)setActionError('无法登录，请检查用户名或稍后重试。');}},
    onLogout:async()=>{clearSession(false);await runtimeClient.logout().catch(()=>undefined);},
    onSend:text=>{
      if(text.length>16000){setActionError('消息太长，请分开发送。');return false;}
      setActionError(undefined);
      return outbox.send(text);
    },
    onRetryMessage:id=>outbox.retry(id),
    onCancelMessage:id=>outbox.cancel(id),
    onAddAttachment:file=>{
      if(file)setActionError(outbox.add(file)?undefined:'一条消息最多添加 10 个附件，请分开发送。');
    },
    onRetryAttachment:id=>outbox.retryDraft(id),
    onRemoveAttachment:id=>{outbox.remove(id);setActionError(undefined);},
    onFontScaleChange: value => { const generation=sessionGeneration.current;setActionError(undefined); void runtimeClient.updateUiPreferences({ schemaVersion: 1, fontScale: value, expectedVersion: uiPreferences.version }).then(result=>{if(generation===sessionGeneration.current)setUiPreferences(result);}).catch(() => {if(generation===sessionGeneration.current)setActionError('字体大小未能保存，请重试。');}); },
    onAvatarChange: (target,file) => { const generation=sessionGeneration.current;setActionError(undefined); void cropAvatarImageBlob(file).then(blob => commitAvatarUpload(uiPreferences, runtimeClient.uploadAvatar(target, blob, uiPreferences.version))).then(result=>{if(generation===sessionGeneration.current)setUiPreferences(result);}).catch(() => {if(generation===sessionGeneration.current)setActionError('头像上传失败，已保留原头像。');}); },
    onConfirm: (id,decision)=>submitConfirmation(id,decision),
    onModifyConfirmation:(id,fields)=>{const value=Number(fields.value);if(!fields.value.trim()||!Number.isFinite(value))return false;return submitConfirmation(id,'modify',{value});},
    onEditMemory:id=>{const generation=sessionGeneration.current;setActionError(undefined);void runtimeClient.getMemory(id).then(result=>{if(generation===sessionGeneration.current)setMemoryEditor(result);}).catch(()=>{if(generation===sessionGeneration.current)setActionError('记忆暂时无法打开，请重试。');});},
    onCloseMemoryEditor:()=>setMemoryEditor(undefined),
    onSaveMemory:input=>{setActionError(undefined);void commitMemoryUpdate(runtimeClient.updateMemory(input.memoryId,{schemaVersion:1,expectedVersion:input.expectedVersion,fields:input.fields,reason:input.reason,clientActionKey:crypto.randomUUID()}),()=>runtimeClient.getMemory(input.memoryId)).then(result=>{setMemoryEditor(result.view);if(result.conflicted)setActionError('这条记忆已经变化，已刷新为最新版本，请重新确认。');else{setMemoryEditor(undefined);if(session)void load();}}).catch(()=>setActionError('记忆修改未能保存，请重试。'));},
    onRetractMemory:id=>{setActionError(undefined);void runtimeClient.getMemory(id).then(view=>runtimeClient.retractMemory(id,{schemaVersion:1,expectedVersion:view.version,reason:'用户从记忆卡片撤回',clientActionKey:crypto.randomUUID()})).then(()=>{setMemoryEditor(undefined);if(session)return load();}).catch(()=>setActionError('记忆撤回未完成，请重试。'));},
    onTtsAction: (messageId, action) => {
      const setTts=(id:string,status:NonNullable<ChatMessage['tts']>['status'])=>{
        if(generation===sessionGeneration.current) setPlayback(previous=>new Map(previous).set(id,{status}));
      };
      if (action === 'request') {
        const existingAudio = audioByMessage.current.get(messageId);
        if (existingAudio) { void existingAudio.play().then(() => setTts(messageId, 'playing')).catch(() => setTts(messageId, 'failed')); return; }
        const key = ttsKeys.current.get(messageId) ?? crypto.randomUUID();
        ttsKeys.current.set(messageId, key);
        setTts(messageId, 'preparing');
        const poll = async (remaining = 30): Promise<void> => {
          try {
            if(generation!==sessionGeneration.current) return;
            const result = await runtimeClient.requestTts(messageId, key);
            if(generation!==sessionGeneration.current) return;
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
