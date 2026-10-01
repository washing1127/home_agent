import { useEffect, useState } from 'react';
import type { SenderView } from './types';

export function Avatar({ sender }: { readonly sender: SenderView }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [sender.avatarUrl]);
  return <div className="avatar" aria-hidden={sender.avatarUrl && !failed ? undefined : true}>{sender.avatarUrl && !failed ? <img src={sender.avatarUrl} alt={`${sender.displayName}头像`} onError={() => setFailed(true)} /> : <span>{sender.fallbackText}</span>}</div>;
}
