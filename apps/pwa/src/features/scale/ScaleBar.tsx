import { useCallback, useEffect, useRef, useState } from 'react';
import { SafeError } from '@home-health/contracts';
import { ChatIcon } from '../chat/ChatIcon';
import type { ScaleApi, ScaleSession, ScaleSnapshot } from './api';
import './scale.css';

export interface ScaleAccess {
  api: ScaleApi;
  onExpired: () => void;
}

const dismissedKey = 'home-health:dismissed-scale-request';
function readDismissed() {
  try { return sessionStorage.getItem(dismissedKey) ?? undefined; }
  catch { return undefined; }
}

function memberLabel(view:ScaleSnapshot, id:string) {
  const member = view.members.find(m=>m.id===id);
  if (!member) return '成员已不可用';
  const same = view.members.filter(m=>m.name===member.name);
  return same.length===1 ? member.name : `${member.name}（同名成员 ${same.indexOf(member)+1}）`;
}

function isActive(session: ScaleSession | null | undefined) {
  return session?.status==='waiting' || session?.status==='connected';
}

function resultText(session: ScaleSession, name: string) {
  switch (session.status) {
    case 'completed': return `${name} · ${session.grams / 1000} 公斤，已记录`;
    case 'cancelled': return `${name}的称重已取消`;
    case 'expired': return '60 秒内未收到稳定体重，请重新称重。';
    case 'failed': return '未读到有效体重，请检查秤和小智后重试。';
  }
}

function Waiting({session, deadline}: {session:ScaleSession; deadline:number}) {
  const [now,setNow] = useState(Date.now);
  useEffect(()=>{
    const timer = setInterval(()=>setNow(Date.now()), 500);
    return ()=>clearInterval(timer);
  },[]);
  const seconds = Math.ceil((deadline-now)/1000);
  if (seconds<=0) return <span role="status">正在核对称重结果…</span>;
  return <>
    <span role="status">{session.status==='waiting' ? '请上秤站稳。未连接时轻踩唤醒。' : '秤已连接，请站稳，等待读数。'}</span>
    <span role="timer">剩余 {seconds} 秒</span>
  </>;
}

interface ScaleBarProps extends ScaleAccess {
  offline: boolean;
  mode?: 'entry' | 'panel' | 'hidden';
  onOpen?: () => void;
}

export function ScaleBar({api, onExpired, offline, mode='panel', onOpen}: ScaleBarProps) {
  const [view,setView] = useState<ScaleSnapshot & {serverOffsetMs:number}>();
  const [deadline,setDeadline] = useState(0);
  const [verifyUntil,setVerifyUntil] = useState(0);
  const [selected,setSelected] = useState<string>();
  const [dismissed,setDismissed] = useState(readDismissed);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [loadFailed,setLoadFailed] = useState(false);
  const expiry = useRef(onExpired);
  expiry.current = onExpired;
  const operator = useRef<string>(undefined);
  const measuring = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const writing = useRef<AbortController | null>(null);
  const retry = useRef<{subjectId:string;requestId:string;deadlineMs:number} | null>(null);
  const countdown = useRef<{requestId:string;end:number}>(undefined);
  const session = view?.session;
  const active = isActive(session);
  const subjectId = active ? session?.subjectId : selected ?? view?.operatorId;

  function dismiss() {
    if (!session || active) return;
    setDismissed(session.requestId);
    // Remember only the opaque request ID in this tab, never a name or weight.
    try { sessionStorage.setItem(dismissedKey,session.requestId); }
    catch { /* Dismissal still applies until the page reloads. */ }
  }

  const applyView = useCallback((next:ScaleSnapshot & {serverOffsetMs:number})=>{
    const current = next.session;
    const finished = current && (current.status==='completed' || current.status==='cancelled');
    const recovered = current && current.requestId===retry.current?.requestId;
    const measuredHere = measuring.current || recovered;
    measuring.current = isActive(current);
    setView(next);
    if (current && measuring.current) {
      const end = Date.now()+current.remainingMs;
      // A slow response may shorten the displayed window but can never restart it.
      const earlier = countdown.current?.requestId===current.requestId ? Math.min(countdown.current.end,end) : end;
      countdown.current = {requestId:current.requestId,end:earlier};
      setDeadline(earlier);
    }
    setLoadFailed(false);
    if (isActive(current)) setSelected(current?.subjectId);
    else if (finished && measuredHere) setSelected(undefined);
    if (recovered) {
      setVerifyUntil(0);
      retry.current=null;
      setError('');
    }
  },[]);

  const load = useCallback(async () => {
    if (reading.current || writing.current || document.hidden) return;
    const controller = new AbortController();
    reading.current = controller;
    try {
      const next = await api.load(AbortSignal.any([controller.signal,AbortSignal.timeout(6_000)]));
      if (controller.signal.aborted) return;
      if (operator.current && next.operatorId!==operator.current) return expiry.current();
      operator.current = next.operatorId;
      applyView(next);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof SafeError && cause.code==='AUTH_SESSION_INVALID') return expiry.current();
      // Older deployments may return a non-JSON 404. Keep weighing optional for chat.
      if (!operator.current && cause instanceof SafeError && ['NOT_FOUND','INVALID_API_RESPONSE'].includes(cause.code)) return;
      setLoadFailed(true);
    } finally {
      if (reading.current===controller) reading.current=null;
    }
  },[api,applyView]);

  useEffect(()=>{
    if (offline) return;
    const refresh = ()=>{void load();};
    refresh();
    document.addEventListener('visibilitychange',refresh);
    return ()=>{
      document.removeEventListener('visibilitychange',refresh);
      reading.current?.abort();
      reading.current=null;
    };
  },[load,offline]);
  useEffect(()=>()=>{writing.current?.abort();},[]);
  useEffect(()=>{
    if (!verifyUntil) return;
    const timer = setTimeout(()=>{
      setVerifyUntil(0);
      retry.current=null;
      setError('60 秒内未确认称重请求，请重新开始。');
      if (!offline) void load();
    },Math.max(0,verifyUntil-Date.now()));
    return ()=>clearTimeout(timer);
  },[verifyUntil,offline,load]);
  useEffect(()=>{
    if (offline || (!active && !verifyUntil && !loadFailed && view?.online!==false)) return;
    const timer = setInterval(()=>{void load();},active || verifyUntil ? 1500 : 10_000);
    return ()=>clearInterval(timer);
  },[active,verifyUntil,view?.online,offline,loadFailed,load]);

  async function submit() {
    if (offline || !view || !subjectId || writing.current) return;
    const clickedAt = Date.now();
    reading.current?.abort();
    reading.current=null;
    const controller = new AbortController();
    writing.current=controller;
    setBusy(true);
    setVerifyUntil(0);
    setError('');
    dismiss();
    let reconcile = false;
    try {
      const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(6_000)]);
      let result: ScaleSession;
      if (active && session) {
        result = await api.cancel(session.requestId,signal);
      } else {
        if (retry.current?.subjectId!==subjectId) {
          const end = clickedAt+60_000;
          const requestId = crypto.randomUUID();
          countdown.current = {requestId,end};
          retry.current = {subjectId,requestId,deadlineMs:end+view.serverOffsetMs};
        }
        result = await api.start(retry.current,signal);
      }
      if (controller.signal.aborted) return;
      applyView({...view,session:result});
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof SafeError && cause.code==='AUTH_SESSION_INVALID') return expiry.current();
      if (cause instanceof SafeError && !cause.retryable && cause.code!=='INVALID_API_RESPONSE') retry.current=null;
      if (retry.current && countdown.current) setVerifyUntil(countdown.current.end);
      reconcile=true;
      setError(cause instanceof SafeError ? cause.userMessage : '称重请求未确认，请重试。');
    } finally {
      if (writing.current===controller) {
        writing.current=null;
        setBusy(false);
        // A lost POST response may still have started or completed a measurement.
        if (reconcile) void load();
      }
    }
  }

  // Keep the request, polling and deadline alive while the user returns to chat.
  if (mode === 'hidden') return null;
  if (!view) return loadFailed && !offline ? <button type="button" className="scale-retry" onClick={()=>{void load();}}>称重暂不可用，点此重试</button> : null;
  const result = session && session.requestId!==dismissed && resultText(session,memberLabel(view,session.subjectId));
  if (mode === 'entry') {
    const note = active || busy || verifyUntil ? '进行中' : result ? '查看结果' : '';
    return <button type="button" className="menu-item" aria-label="称重" onClick={onOpen}>
      <ChatIcon name="scale"/>称重{note && <span className="menu-note">{note}</span>}
    </button>;
  }
  const missing = !view.members.some(m=>m.id===subjectId);
  return <section className="scale-bar" aria-label="家庭称重">
    <div className="scale-row">
      <label>测量人
        <select value={subjectId} disabled={busy || active || !!verifyUntil} onChange={event=>{
          setSelected(event.target.value);
          dismiss();
          retry.current=null;
          setError('');
        }}>
          {missing && <option disabled value={subjectId}>请重新选择</option>}
          {view.members.map(m=><option key={m.id} value={m.id}>{m.id===view.operatorId && '我 · '}{memberLabel(view,m.id)}</option>)}
        </select>
      </label>
      {active ? <button type="button" disabled={busy || offline} onClick={()=>{void submit();}}>取消称重</button>
        : view.online ? <button type="button" disabled={busy || offline || missing} onClick={()=>{void submit();}}>
          <ChatIcon name="scale"/>{busy ? '正在开始' : '开始称重'}</button>
        : <button type="button" disabled={offline} onClick={()=>{void load();}}>小智离线 · 刷新</button>}
    </div>
    {active && session && <div className="scale-wait"><Waiting session={session} deadline={deadline}/></div>}
    {result && <div className="scale-result"><strong role="status">{result}</strong>
      <button type="button" aria-label="关闭称重结果" onClick={()=>{dismiss();setSelected(undefined);setError('');}}>×</button>
    </div>}
    {error && !result && <div role="alert">{error}</div>}
    {(loadFailed || (offline && active)) && <div role="status">称重状态暂未更新，联网后自动重试。</div>}
  </section>;
}
