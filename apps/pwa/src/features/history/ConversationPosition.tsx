import {useLayoutEffect, useRef, useState} from 'react';
import {ChatIcon} from '../chat/ChatIcon';
import {MessageList} from '../chat/ChatScreen';
import type {PwaUiActions} from '../chat/types';
import type {ContextWindow, HistoryAccess} from './pages';
import {OlderMessages} from './OlderMessages';

interface Props {
  targetId:string;
  history: HistoryAccess;
  actions: PwaUiActions|undefined;
  offline:boolean;
  back:()=>void;
  onLatest:()=>void;
}

export function ConversationPosition({targetId,history,actions,offline,back,onLatest}:Props) {
  const [page,setPage]=useState<ContextWindow>();
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  const request=useRef<AbortController|null>(null);
  const surface=useRef<HTMLElement>(null);
  const placed=useRef(false);

  async function load() {
    if(request.current) return;
    const controller=new AbortController();
    request.current=controller;
    setError(false);
    setBusy(true);
    try {
      if(offline) throw new Error('offline');
      const direction=page?'newer':'around';
      const anchor=page?.messages.at(-1)?.id??targetId;
      const result=await history.context(anchor,direction,controller.signal);
      if(controller.signal.aborted) return;
      if(!page && !result.messages.some(item=>item.id===targetId)) throw new Error('Missing target');
      setPage(current=>current
        ? {...current,hasNewer:result.hasNewer,messages:[...current.messages,...result.messages]}
        : result);
    } catch {
      if(!controller.signal.aborted) setError(true);
    } finally {
      if(request.current===controller) {request.current=null;setBusy(false);}
    }
  }

  async function older(id:string,signal:AbortSignal) {
    const result=await history.context(id,'older',signal);
    if(signal.aborted) return;
    setPage(current=>current && {...current,hasOlder:result.hasOlder,messages:[...result.messages,...current.messages]});
  }

  useLayoutEffect(()=>{
    window.scrollTo(0,0);
    void load();
    return ()=>{request.current?.abort();request.current=null;};
  },[]);
  useLayoutEffect(()=>{
    if(!page || placed.current) return;
    const row=surface.current?.querySelector<HTMLElement>('[aria-current="location"]');
    if(!row) return;
    placed.current=true;
    row.focus({preventScroll:true});
    row.scrollIntoView({block:row.offsetHeight>window.innerHeight*.6?'start':'center'});
  },[page]);

  const first=page?.messages[0];
  return <main className="pwa-shell conversation-position">
    <header className="history-header">
      <button type="button" onClick={back}><ChatIcon name="back"/>返回</button>
      <h1>家庭助手</h1>
    </header>
    {offline && <p role="status">网络已断开，恢复后再试。</p>}
    <section ref={surface} className="chat-screen" aria-label="原对话">
      {first && page?.hasOlder && <OlderMessages key={first.id} surface={surface}
        history={{older}} cursor={first.id} offline={offline}/>}
      {page && <MessageList messages={page.messages} actions={actions} visible targetId={targetId}/>}
      {busy && <p role="status">正在加载对话…</p>}
      {error && !offline && <p role="alert">暂时无法查看这段对话，请重试。</p>}
      {!busy && !offline && (error || page?.hasNewer) &&
        <button className="history-more" type="button" onClick={()=>void load()}>{error?'重试':'查看后续消息'}</button>}
    </section>
    <div className="position-actions">
      <button type="button" onClick={onLatest}>回到最新聊天</button>
    </div>
  </main>;
}
