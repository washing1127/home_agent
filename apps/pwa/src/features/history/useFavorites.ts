import {useRef, useState} from 'react';
import {SafeError} from '@home-health/contracts';
import type {ApiClient} from '../../api/http-client';
import type {FavoriteControls} from '../chat/types';

interface Selection {id:string;favorite?:boolean}

// Live chat and a jump into older messages can display the same reply.
// Keep only message IDs here, scoped to the active login.
export function useFavorites(client:Pick<ApiClient,'setFavorite'>,offline:boolean,expire:()=>void) {
  const [selected,setSelected]=useState(new Set<string>());
  const [failed,setFailed]=useState(new Set<string>());
  const [busy,setBusy]=useState(new Set<string>());
  const writes=useRef(new Map<string,AbortController>());
  const revision=useRef(0);
  const revisions=useRef(new Map<string,number>());
  function reset() {
    revision.current++;
    for(const controller of writes.current.values()) controller.abort();
    writes.current.clear();
    revisions.current.clear();
    setSelected(new Set());
    setFailed(new Set());
    setBusy(new Set());
  }

  // A delayed timeline refresh must never undo a newer tap.
  function receive(items:readonly Selection[],started:number) {
    const applicable=items.filter(item=>item.favorite!==undefined &&
      !writes.current.has(item.id) && (revisions.current.get(item.id)??0)<=started);
    if(!applicable.length) return;
    setSelected(previous=>{
      const next=new Set(previous);
      for(const item of applicable) {
        if(item.favorite) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  }

  async function save(messageId:string,favorite:boolean) {
    if(offline || writes.current.has(messageId)) return;
    const controller=new AbortController();
    writes.current.set(messageId,controller);
    setBusy(new Set(writes.current.keys()));
    setFailed(prev=>{const next=new Set(prev);next.delete(messageId);return next;});
    try {
      const response=await client.setFavorite({messageId,favorite},
        AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]));
      if(controller.signal.aborted) return;
      if(response.messageId!==messageId || response.favorite!==favorite) throw new Error('Invalid favorite receipt');
      revisions.current.set(messageId,++revision.current);
      setSelected(previous=>{
        const next=new Set(previous);
        if(favorite) next.add(messageId); else next.delete(messageId);
        return next;
      });
    } catch(error) {
      if(controller.signal.aborted) return;
      if(error instanceof SafeError && error.code==='AUTH_SESSION_INVALID') return expire();
      setFailed(previous=>new Set(previous).add(messageId));
    } finally {
      if(writes.current.get(messageId)===controller) {
        writes.current.delete(messageId);
        setBusy(new Set(writes.current.keys()));
      }
    }
  }

  const controls:FavoriteControls={selected,busy,failed,offline,save};
  return {controls,reset,receive,revision};
}
