import { useEffect, useState } from 'react';
import { AttachmentSheet } from '../attachments/AttachmentSheet';
import { VoiceRecorder } from '../audio/VoiceRecorder';

export interface ChatComposerProps {
  readonly disabled?: boolean | undefined;
  readonly onSend?: ((text: string) => boolean | void | Promise<boolean | void>) | undefined;
  readonly onAddAttachment?: ((file?: File) => void) | undefined;
  readonly hasReadyAttachment?: boolean | undefined;
  readonly requestedDraft?: string | undefined;
}

export function ChatComposer({ disabled = false, onSend, onAddAttachment, hasReadyAttachment = false, requestedDraft }: ChatComposerProps) {
  const [text, setText] = useState('');
  const [sheetOpen,setSheetOpen]=useState(false),[recording,setRecording]=useState(false),[recordingMessage,setRecordingMessage]=useState<string>();
  useEffect(()=>{if(requestedDraft!==undefined)setText(requestedDraft);},[requestedDraft]);
  const submit = () => {
    const trimmed = text.trim();
    if ((trimmed.length === 0 && !hasReadyAttachment) || disabled) return;
    const result=onSend?.(trimmed);
    if(result&&typeof result==='object'){void result.then(saved=>{if(saved!==false)setText(current=>current===text?'':current);}).catch(()=>undefined);return;}
    if (result !== false) setText('');
  };

  return <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
    <label className="sr-only" htmlFor="message-input">消息</label>
    <div className="composer-actions">
      <button type="button" data-composer-control="attachment" aria-label="添加附件" disabled={disabled} onClick={()=>setSheetOpen(true)}>＋</button>
      <textarea data-composer-control="text" id="message-input" aria-label="消息" value={text} disabled={disabled} onChange={(event) => setText(event.target.value)} onKeyDown={(event)=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();submit();}}} placeholder="输入想说的话" rows={1} />
      <button type="button" data-composer-control="record" aria-label="开始录音" disabled={disabled} aria-pressed={recording} onClick={()=>setRecording(true)}>录音</button>
      <button type="submit" data-composer-control="send" disabled={disabled || (text.trim().length === 0 && !hasReadyAttachment)}>发送</button>
    </div>
    <AttachmentSheet open={sheetOpen} onClose={()=>setSheetOpen(false)} onSelect={file=>onAddAttachment?.(file)}/>
    {recording?<VoiceRecorder maxDurationSeconds={300} onCancel={()=>setRecording(false)} onComplete={file=>{onAddAttachment?.(file);setRecording(false);setRecordingMessage('录音已准备上传');}}/>:null}
    {recordingMessage ? <p className="message-status" role={recordingMessage.includes('无法') ? 'alert' : 'status'}>{recordingMessage}</p> : null}
  </form>;
}
