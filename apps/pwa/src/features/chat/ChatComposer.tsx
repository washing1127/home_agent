import { useEffect, useRef, useState } from 'react';
import { AttachmentSheet } from '../attachments/AttachmentSheet';
import { VoiceRecorder } from '../audio/VoiceRecorder';
import { ChatIcon } from './ChatIcon';

export interface ChatComposerProps {
  readonly disabled?: boolean | undefined;
  readonly onSend?: ((text: string) => boolean | void | Promise<boolean | void>) | undefined;
  readonly onAddAttachment?: ((file?: File) => void) | undefined;
  readonly hasFailedAttachment?: boolean | undefined;
  readonly hasReadyAttachment?: boolean | undefined;
  readonly requestedDraft?: string | undefined;
}

export function ChatComposer({ disabled = false, onSend, onAddAttachment, hasFailedAttachment = false, hasReadyAttachment = false, requestedDraft }: ChatComposerProps) {
  const [text, setText] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingReady, setRecordingReady] = useState(false);
  const camera = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (requestedDraft !== undefined) setText(requestedDraft);
  }, [requestedDraft]);
  const canSend = !disabled && !hasFailedAttachment && (text.trim().length > 0 || hasReadyAttachment);
  const submit = () => {
    if (!canSend) return;
    const clearAccepted = (accepted: boolean | void) => {
      if (accepted === false) return;
      setText(current => current === text ? '' : current);
      setRecordingReady(false);
    };
    const result = onSend?.(text.trim());
    if (result instanceof Promise) void result.then(clearAccepted, () => undefined);
    else clearAccepted(result);
  };

  return <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
    <div className="composer-actions" inert={sheetOpen}>
      <button type="button" data-composer-control="attachment" aria-label="添加附件" disabled={disabled}
        onClick={() => setSheetOpen(true)}><ChatIcon name="add" /></button>
      <button type="button" data-composer-control="camera" aria-label="拍照" disabled={disabled}
        onClick={() => camera.current?.click()}><ChatIcon name="camera" /></button>
      <input hidden ref={camera} type="file" accept="image/*" capture="environment" disabled={disabled}
        onChange={event => {
          const photo = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (photo) onAddAttachment?.(photo);
        }} />
      <div className="composer-input">
        <textarea data-composer-control="text" id="message-input" aria-label="消息" value={text} disabled={disabled}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
          onChange={event => setText(event.target.value)} placeholder="说点什么…" rows={1} />
        <button type="button" data-composer-control="record" aria-label="开始录音" disabled={disabled}
          aria-pressed={recording} onClick={() => setRecording(true)}><ChatIcon name="mic" /></button>
      </div>
      <button type="submit" data-composer-control="send" aria-label="发送" disabled={!canSend}>
        <ChatIcon name="send" />
      </button>
    </div>
    <AttachmentSheet open={sheetOpen} onClose={() => setSheetOpen(false)} onSelect={file => onAddAttachment?.(file)} />
    {recording && <VoiceRecorder maxDurationSeconds={300} onCancel={() => setRecording(false)}
      onComplete={file => {
        onAddAttachment?.(file);
        setRecording(false);
        setRecordingReady(true);
      }} />}
    {recordingReady && <p className="sr-only" role="status">录音已准备上传</p>}
  </form>;
}
