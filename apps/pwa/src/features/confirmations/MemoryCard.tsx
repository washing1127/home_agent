import type { MemoryCardModel } from '../chat/types';

export function MemoryCard({ memory,onEdit,onRetract }: { readonly memory: MemoryCardModel;readonly onEdit?:(id:string)=>void;readonly onRetract?:(id:string)=>void }) {
  const labels={active:'已记住',pending:'等待确认',retracted:'已撤回',rejected:'已拒绝',superseded:'已被取代'} as const,label=labels[memory.status],actionable=memory.status==='active';
  return <section className="interaction-card memory-card" aria-label={label}>
    <p className="card-kicker">{label}</p>
    <p>{memory.summary}</p>
    <p className="card-meta">关于：{memory.about}</p>
    {actionable?<div className="card-actions"><button type="button" onClick={()=>onEdit?.(memory.id)}>修改记忆</button><button type="button" onClick={()=>onRetract?.(memory.id)}>撤回记忆</button></div>:null}
  </section>;
}
