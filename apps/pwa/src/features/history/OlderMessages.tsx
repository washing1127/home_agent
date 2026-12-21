import {useEffect, useRef, useState, type RefObject} from 'react';
import type {HistoryAccess} from './pages';

interface Props {
  history:Pick<HistoryAccess,'older'>;
  cursor:string;
  offline:boolean;
  surface:RefObject<HTMLElement|null>;
}

export function OlderMessages({history,cursor,offline,surface}:Props) {
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [release,setRelease]=useState(false);
  const request=useRef<AbortController|null>(null);

  async function more() {
    if (request.current || offline) return;
    const controller=new AbortController();
    request.current=controller;
    setBusy(true);
    setFailed(false);
    try {
      await history.older(cursor,controller.signal);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if(request.current===controller) {request.current=null;setBusy(false);}
    }
  }

  const load=useRef(more);
  load.current=more;
  useEffect(()=>{
    const target=surface.current;
    if(!target) return;
    let start:Touch | undefined;
    let armed=false;
    function reset() {
      start=undefined;
      armed=false;
      setRelease(false);
    }
    function begin(e:TouchEvent) {
      reset();
      if (window.scrollY<=1 && e.touches.length===1 && !request.current) start=e.touches[0];
    }
    function move(e:TouchEvent) {
      if(!start) return;
      const finger=e.touches[0];
      if(!finger || e.touches.length!==1 || window.scrollY>1) return reset();
      const dy=finger.clientY-start.clientY;
      if (dy<0 || Math.abs(finger.clientX-start.clientX)>Math.max(dy,12)) return reset();
      if (dy>4 && e.cancelable) e.preventDefault();
      armed=dy>=56;
      setRelease(armed);
    }
    function finish() {
      if(armed && window.scrollY<=1) void load.current();
      reset();
    }
    target.addEventListener('touchstart',begin,{passive:true});
    target.addEventListener('touchmove',move,{passive:false});
    target.addEventListener('touchend',finish);
    target.addEventListener('touchcancel',reset);
    return ()=>{
      target.removeEventListener('touchstart',begin);
      target.removeEventListener('touchmove',move);
      target.removeEventListener('touchend',finish);
      target.removeEventListener('touchcancel',reset);
      request.current?.abort();
      request.current=null;
    };
  },[surface]);

  return <button className="older-messages" type="button" aria-live="polite"
    disabled={busy || offline} onClick={()=>void more()}>
    {busy?'正在加载…':offline?'联网后查看更早的消息':release?'松开加载更早的消息':failed?'加载失败，点此重试':'下拉或点此查看更早的消息'}
  </button>;
}
