import { useState } from 'react';

export interface ChatComposerProps {
  readonly disabled?: boolean | undefined;
  readonly onSend?: ((text: string) => boolean | void) | undefined;
  readonly onAddAttachment?: ((file?: File) => void) | undefined;
  readonly hasReadyAttachment?: boolean | undefined;
}

export function ChatComposer({ disabled = false, onSend, onAddAttachment, hasReadyAttachment = false }: ChatComposerProps) {
  const [text, setText] = useState('');
  const submit = () => {
    const trimmed = text.trim();
    if ((trimmed.length === 0 && !hasReadyAttachment) || disabled) return;
    if (onSend?.(trimmed) !== false) setText('');
  };

  return <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
    <label className="sr-only" htmlFor="message-input">消息</label>
    <textarea id="message-input" aria-label="消息" value={text} disabled={disabled} onChange={(event) => setText(event.target.value)} placeholder="输入想说的话" rows={2} />
    <div className="composer-actions">
      <label className="attachment-button">添加附件
        <input aria-label="添加附件" type="file" disabled={disabled} onChange={(event) => onAddAttachment?.(event.currentTarget.files?.[0])} />
      </label>
      <button type="submit" disabled={disabled || (text.trim().length === 0 && !hasReadyAttachment)}>发送</button>
    </div>
  </form>;
}
