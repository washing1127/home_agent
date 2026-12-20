import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SafeError } from '@home-health/contracts';
import { AliasesPanel } from './AliasesPanel';
import { MembersPanel } from './MembersPanel';
import { RelationsPanel } from './RelationsPanel';
import { todayIn, type FamilyScreen, type FamilySnapshot } from './model';
import type { FamilyApi } from './api';
import './family.css';

export interface FamilyAccess {
  api: FamilyApi;
  timezone: string;
  onDenied: (expired:boolean) => void;
  onSelfChange: (name:string, avatarChanged:boolean) => void;
}

const panels = {members:MembersPanel, relations:RelationsPanel, aliases:AliasesPanel};
const tabs = {members:'成员', relations:'关系', aliases:'称呼'} as const;
const first:FamilyScreen = {tab:'members'};

export function FamilyPage({api,timezone,onDenied,onSelfChange,offline}:FamilyAccess & {offline:boolean}) {
  const navigate = useNavigate();
  const location = useLocation();
  const currentPage = useRef(location.key);
  // Only an opaque step number is stored in browser history, never a name, ID or form.
  const [path,setPath] = useState<FamilyScreen[]>([first]);
  const step = location.state?.step;
  const depth = Number.isInteger(step) && path[step] ? Number(step) : 0;
  const screen = path[depth] ?? first;
  const Panel = panels[screen.tab];
  const [family,setFamily] = useState<FamilySnapshot>();
  const [busy,setBusy] = useState(false);
  const [conflict,setConflict] = useState(false);
  const [error,setError] = useState('');
  const [saved,setSaved] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const retry = useRef<{signature:string; image?:Blob; key:string} | null>(null);
  const denied = useRef(onDenied);
  denied.current = onDenied;

  function back() {
    if (location.key!==currentPage.current || (request.current && family)) return;
    if (depth || location.state?.fromChat) void navigate(-1);
    else void navigate('/',{replace:true});
  }
  function go(next:FamilyScreen) {
    if (request.current) return;
    setPath([...path.slice(0,depth+1),next]);
    void navigate('#family',{state:{step:depth+1}});
  }
  useLayoutEffect(()=>{
    currentPage.current=location.key;
    title.current?.focus({preventScroll:true});
    window.scrollTo(0,0);
    setError('');
    retry.current=null;
    // Discard forms when going back. Forward must never reopen an old relation by index.
    setPath(prev=>prev.length>depth+1 ? prev.slice(0,depth+1) : prev);
  },[location.key,depth]);
  useEffect(()=>{
    if (!saved) return;
    const timer = setTimeout(()=>setSaved(false),2200);
    return ()=>clearTimeout(timer);
  },[saved]);
  useEffect(()=>{ if (error) alert.current?.focus(); },[error]);

  function report(cause:unknown) {
    if (cause instanceof SafeError) {
      if (cause.code==='AUTH_SESSION_INVALID' || cause.code==='FORBIDDEN') {
        setFamily(undefined);
        denied.current(cause.code==='AUTH_SESSION_INVALID');
        void navigate('/',{replace:true});
        return;
      }
      if (cause.code==='STATE_CONFLICT') setConflict(true);
      setError(cause.userMessage);
    } else setError('操作未完成，请重试。');
  }

  async function run(send:(signal:AbortSignal)=>Promise<FamilySnapshot>, writing:boolean) {
    if (request.current || offline || (writing && conflict)) return false;
    const controller = new AbortController();
    request.current=controller;
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30_000)]);
      const view=await send(signal);
      if (controller.signal.aborted) return false;
      if (family && view.operatorId!==family.operatorId) {
        denied.current(true);
        return false;
      }
      retry.current=null;
      setFamily(view);
      setConflict(false);
      if (writing) {
        setSaved(true);
        const self=view.members.find(m=>m.id===view.operatorId)!;
        const previous=family?.members.find(m=>m.id===view.operatorId);
        if (previous && (self.displayName!==previous.displayName || self.avatarUrl!==previous.avatarUrl)) {
          onSelfChange(self.displayName,self.avatarUrl!==previous.avatarUrl);
        }
      } else if (depth && location.key===currentPage.current) void navigate(-depth);
      return true;
    } catch (cause) {
      if (!controller.signal.aborted) report(cause);
      return false;
    } finally {
      if (request.current===controller) {
        request.current=null;
        setBusy(false);
      }
    }
  }

  useEffect(()=>{
    void run(api.load,false);
    return ()=>{
      request.current?.abort();
      request.current=null;
    };
  },[api]);

  function operationKey(signature:string,image?:Blob) {
    const last=retry.current;
    if (last && last.signature===signature && last.image===image) return last.key;
    const key=crypto.randomUUID();
    retry.current={signature,key,...(image?{image}:{})};
    return key;
  }
  return <main className="pwa-shell family-page">
    <header className="family-header">
      <button type="button" className="family-link" onClick={back} disabled={busy && !!family}>
        <span className="family-chev" aria-hidden="true"/>返回
      </button>
      <h1 ref={title} tabIndex={-1}>{screen.title ?? '家庭管理'}</h1>
    </header>
    {!screen.mode && <nav aria-label="家庭管理" className="family-tabs">
      {(Object.keys(tabs) as (keyof typeof tabs)[]).map(tab=>
        <button type="button" key={tab} aria-pressed={tab===screen.tab} disabled={busy}
          onClick={()=>{setPath([{tab}]);setSaved(false);}}>{tabs[tab]}</button>)}
    </nav>}
    {offline && <p className="family-note" role="status">当前离线，联网后请手动重试。</p>}
    {saved && <p className="family-saved" role="status">已保存</p>}
    {(error || conflict) && <div role="alert" ref={alert} tabIndex={-1}>{error || '家庭资料已变更，请刷新列表。'}</div>}
    {(!family || conflict) && (busy ? <p role="status">正在加载家庭资料…</p> :
      <button className="family-secondary" type="button" disabled={offline} onClick={()=>void run(api.load,false)}>
        {conflict?'放弃本次修改，刷新列表':'重新加载'}
      </button>)}
    {family && <Panel key={location.key} family={family} screen={screen} busy={busy}
      offline={offline || conflict} today={todayIn(timezone)} back={back} go={go}
      save={action=>run(signal=>api.write(action,family.version,operationKey(JSON.stringify(action)),signal),true)}
      saveAvatar={(id,blob)=>run(signal=>api.avatar(id,blob,family.version,operationKey(id,blob),signal),true)}/>}
  </main>;
}
