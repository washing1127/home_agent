import type { MemoryCardModel } from '../chat/types';

export function MemoryCard({ memory,onEdit,onRetract }: { readonly memory: MemoryCardModel;readonly onEdit?:(id:string)=>void;readonly onRetract?:(id:string)=>void }) {
  const retracted = memory.status === 'retracted';
  return <section className="interaction-card memory-card" aria-label={retracted ? '已撤回的记忆' : '已记住'}>
    <p className="card-kicker">{retracted ? '已撤回' : '已记住'}</p>
    <p>{memory.summary}</p>
    <p className="card-meta">关于：{memory.about}</p>
    {!retracted?<div className="card-actions"><button type="button" onClick={()=>onEdit?.(memory.id)}>修改记忆</button><button type="button" onClick={()=>onRetract?.(memory.id)}>撤回记忆</button></div>:null}
  </section>;
}
