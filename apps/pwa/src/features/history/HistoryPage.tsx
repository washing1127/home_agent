import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import {ChatIcon} from '../chat/ChatIcon';
import {ConversationPosition} from './ConversationPosition';
import {messageTime} from '../chat/MessageRow';
import type {ChatMessage,PwaUiActions} from '../chat/types';
import {searchFilter, type HistoryAccess, type HistoryFilter, type MessageWindow} from './pages';
import './history.css';

function Match({text,query}:{text:string;query:string}) {
  const at=query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if(at<0) return <>{text.slice(0,120)}</>;
  const start=Math.max(0,at-16);
  return <>{start>0?'…':''}{text.slice(start,at)}<mark>{text.slice(at,at+query.length)}</mark>
    {text.slice(at+query.length,at+query.length+90)}</>;
}

function Result({message,query,jump}:{message:ChatMessage;query:string;jump:()=>void}) {
  const files=message.attachments??[];
  const label=message.role==='user'?'我':message.role==='assistant'?'家庭助手':'系统';
  const status=message.assistantState==='superseded'?'旧回复，已停止'
    :message.assistantState==='failed'?'回复未完成':message.assistantState==='streaming'?'正在回复':'';
  const text=message.role==='assistant' ? message.text.replace(/\*\*([^*\n]+)\*\*/g,'$1') : message.text;
  const preview=text || files.map(file=>file.fileName).join('、') || '附件';
  return <li className="history-item">
    <button type="button" className="history-jump" onClick={jump}>
        <span className="history-meta"><strong>{label}</strong>
          <time dateTime={message.createdAt}>{messageTime(message.createdAt)}</time>
        </span>
        {status && <span className="message-status">{status}</span>}
        <span className="history-preview"><Match text={preview} query={query}/></span>
        <span className="sr-only">查看原对话</span>
    </button>
  </li>;
}

interface HistoryPageProps {
  history: HistoryAccess;
  offline: boolean;
  favorites: boolean;
  actions: PwaUiActions|undefined;
  onLatest: ()=>void;
}

export function HistoryPage({history,offline,favorites,actions,onLatest}:HistoryPageProps) {
  const navigate=useNavigate();
  const location=useLocation();
  const heading=useRef<HTMLHeadingElement>(null);
  const [text,setText]=useState('');
  const [date,setDate]=useState('');
  const [filter,setFilter]=useState<HistoryFilter>({});
  const [page,setPage]=useState<MessageWindow>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const request=useRef<{controller:AbortController;key:string}|null>(null);
  const targetId=typeof location.state?.targetId==='string'?location.state.targetId:undefined;
  const listScroll=useRef<number|null>(null);
  const title=favorites?'收藏对话':'历史对话';
  function jump(id:string) {
    listScroll.current=window.scrollY;
    void navigate(location.hash,{state:{fromChat:!!location.state?.fromChat,targetId:id}});
  }
  useLayoutEffect(()=>{
    if(!targetId && listScroll.current!==null) {
      window.scrollTo(0,listScroll.current);
      listScroll.current=null;
    }
  },[targetId]);
  const back=()=>targetId || location.state?.fromChat ? void navigate(-1) : void navigate('/',{replace:true});

  async function load(next:HistoryFilter, cursor?:string) {
    const key=JSON.stringify([next,cursor]);
    if (request.current && (cursor || request.current.key===key)) return;
    request.current?.controller.abort();
    const controller=new AbortController();
    request.current={controller,key};
    if (!cursor) {
      setFilter(next);
      setPage(undefined);
      if(!targetId) window.scrollTo(0,0);
    }
    setBusy(true);
    setError('');
    try {
      if(offline) throw new Error('offline');
      const result=await history.list(favorites?{...next,favoritesOnly:true}:next,cursor,controller.signal);
      if (controller.signal.aborted) return;
      setPage(previous=>{
        if (!cursor || !previous) return result;
        const seen=new Set(previous.messages.map(m=>m.id));
        return {messages:[...previous.messages,...result.messages.filter(m=>!seen.has(m.id))],cursor:result.cursor};
      });
    } catch {
      if (!controller.signal.aborted) setError('暂时查不到'+title+'，请稍后重试。');
    } finally {
      if (request.current?.controller===controller) { request.current=null; setBusy(false); }
    }
  }

  useLayoutEffect(()=>{
    const previous=window.history.scrollRestoration;
    window.history.scrollRestoration='manual';
    if(!targetId) heading.current?.focus({preventScroll:true});
    void load({});
    return ()=>{window.history.scrollRestoration=previous;request.current?.controller.abort();request.current=null;};
  },[]);
  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape') back();};
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  });

  const filtered=!!(filter.query||filter.from);
  const results=page?.messages.filter(m=>!favorites || actions?.favorites?.selected.has(m.id));
  return <><main hidden={!!targetId} className="pwa-shell history-page">
    <header className="history-header">
      <button type="button" onClick={back}><ChatIcon name="back"/>返回</button>
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
    </header>
    <form className="history-search" role="search" onSubmit={event=>{
      event.preventDefault();
      try { void load(searchFilter(text,date)); } catch { setError('请检查日期。'); }
    }}>
      <input aria-label="搜索内容" type="search" maxLength={100} value={text} autoComplete="off"
        onChange={event=>setText(event.currentTarget.value)} placeholder="搜索对话内容"/>
      <button type="submit" disabled={offline}>搜索</button>
      <label>日期<input type="date" aria-label="日期" value={date} max="9999-12-31"
        onChange={event=>setDate(event.currentTarget.value)}/></label>
      <button type="button" className="history-clear" onClick={()=>{setDate('');setText('');void load({});}}>重置</button>
    </form>
    {offline && <p role="status" className="offline-notice">网络已断开，恢复后再试。</p>}
    <h2>{filtered ? '搜索结果' : favorites?'我的收藏':'最近对话'}</h2>
    {results && results.length>0 && <ul className="history-results">
      {results.map(message=><Result key={message.id} jump={()=>jump(message.id)} message={message} query={filter.query??''}/>)}
    </ul>}
    {!busy && !error && results?.length===0 && !page?.cursor &&
      <p role="status">{filtered?'没有找到匹配的对话，试试其他日期或关键词。':favorites?'点助手回复下方的星标，就能在这里找到它。':'还没有对话。'}</p>}
    {busy && <p role="status">正在查找…</p>}
    {error && !offline && <p role="alert">{error}</p>}
    {!busy && !offline && (error||page?.cursor) && <button className="history-more" type="button"
      onClick={()=>void load(filter,page?.cursor)}>{error?'重试':'查看更多'}</button>}
  </main>
  {targetId && <ConversationPosition key={targetId} targetId={targetId} history={history}
    actions={actions} offline={offline} back={back} onLatest={onLatest}/>}
  </>;
}
