import { useState } from 'react';
import type { MessageAttachment } from './types';

function OriginalAttachment({ attachment }: { readonly attachment: MessageAttachment }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const url = `/api/v1/attachments/${encodeURIComponent(attachment.id)}/content`;
  if (!attachment.mediaType.startsWith('image/')) return <a className="message-file" href={url} target="_blank" rel="noreferrer">{attachment.fileName}</a>;
  return <div className="message-image">
    {failed ? <><p role="status">图片暂时无法加载</p><button type="button" onClick={() => { setAttempt(value => value + 1); setFailed(false); }}>重试加载图片</button></> :
      <a href={url} target="_blank" rel="noreferrer" aria-label={`查看原图：${attachment.fileName}`}><img src={`${url}${attempt ? `?retry=${attempt}` : ''}`} alt={attachment.fileName} loading="lazy" onError={() => setFailed(true)} /></a>}
  </div>;
}

export function MessageAttachments({ attachments }: { readonly attachments: readonly MessageAttachment[] }) {
  return <div className="message-attachments">{attachments.map(attachment => <OriginalAttachment key={attachment.id} attachment={attachment} />)}</div>;
}
