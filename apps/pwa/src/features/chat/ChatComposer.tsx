import { useEffect, useRef, useState } from 'react';

export interface ChatComposerProps {
  readonly disabled?: boolean | undefined;
  readonly onSend?: ((text: string) => boolean | void) | undefined;
  readonly onAddAttachment?: ((file?: File) => void) | undefined;
  readonly hasReadyAttachment?: boolean | undefined;
}

export function ChatComposer({ disabled = false, onSend, onAddAttachment, hasReadyAttachment = false }: ChatComposerProps) {
  const [text, setText] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordingMessage, setRecordingMessage] = useState<string>();
  const recorder = useRef<MediaRecorder | undefined>(undefined);
  const stream = useRef<MediaStream | undefined>(undefined);
  const timeout = useRef<number | undefined>(undefined);
  const release = () => { stream.current?.getTracks().forEach(track => track.stop()); stream.current = undefined; if (timeout.current !== undefined) window.clearTimeout(timeout.current); timeout.current = undefined; };
  useEffect(() => () => { if (recorder.current?.state === 'recording') recorder.current.stop(); release(); }, []);
  const toggleRecording = async () => {
    if (recording) { recorder.current?.stop(); return; }
    setRecordingMessage(undefined);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setRecordingMessage('当前浏览器无法录音，请改用添加附件选择音频文件。'); return; }
    try {
      const activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const activeRecorder = new MediaRecorder(activeStream);
      const chunks: Blob[] = [];
      stream.current = activeStream; recorder.current = activeRecorder;
      activeRecorder.ondataavailable = event => { if (event.data.size > 0) chunks.push(event.data); };
      activeRecorder.onstop = () => {
        const type = activeRecorder.mimeType || chunks[0]?.type || 'audio/webm';
        const extension = type.includes('mp4') ? 'm4a' : 'webm';
        const blob = new Blob(chunks, { type });
        if (blob.size > 0) onAddAttachment?.(new File([blob], `录音-${new Date().toISOString().replaceAll(':', '-')}.${extension}`, { type }));
        release(); recorder.current = undefined; setRecording(false); setRecordingMessage(blob.size > 0 ? '录音已准备上传' : '没有录到有效声音，请重试。');
      };
      activeRecorder.start(); setRecording(true); setRecordingMessage('正在录音，最长 5 分钟。');
      timeout.current = window.setTimeout(() => { if (activeRecorder.state === 'recording') activeRecorder.stop(); }, 5 * 60_000);
    } catch { release(); setRecording(false); setRecordingMessage('无法使用麦克风，请检查浏览器权限。'); }
  };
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
      <button type="button" disabled={disabled} aria-pressed={recording} onClick={() => { void toggleRecording(); }}>{recording ? '停止录音' : '开始录音'}</button>
      <button type="submit" disabled={disabled || (text.trim().length === 0 && !hasReadyAttachment)}>发送</button>
    </div>
    {recordingMessage ? <p className="message-status" role={recordingMessage.includes('无法') ? 'alert' : 'status'}>{recordingMessage}</p> : null}
  </form>;
}
