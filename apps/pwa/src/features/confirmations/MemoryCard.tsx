import type { MemoryCardModel } from '../chat/types';

export function MemoryCard({ memory }: { readonly memory: MemoryCardModel }) {
  const retracted = memory.status === 'retracted';
  return <section className="interaction-card memory-card" aria-label={retracted ? '已撤回的记忆' : '已记住'}>
    <p className="card-kicker">{retracted ? '已撤回' : '已记住'}</p>
    <p>{memory.summary}</p>
    <p className="card-meta">关于：{memory.about}</p>
  </section>;
}
