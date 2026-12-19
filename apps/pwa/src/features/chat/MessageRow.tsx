import { useState } from 'react';
import { ConfirmationCard } from '../confirmations/ConfirmationCard';
import { MemoryCard } from '../confirmations/MemoryCard';
import { TtsControls } from '../tts/TtsControls';
import { FilePreview } from '../attachments/FilePreview';
import { AssistantText } from './AssistantText';
import type { ChatMessage, PwaUiActions } from './types';

interface MessageRowProps {
  readonly message: ChatMessage;
  readonly actions?: PwaUiActions | undefined;
}

function Delivery({ message, actions }: MessageRowProps) {
  if (message.delivery === 'saved') return <span className="sr-only">已保存</span>;
  if (message.delivery === 'send_failed') {
    const failedFile = message.files?.find(file => file.state === 'failed');
    return <div className="inline-actions send-error">
      <span role="alert">{failedFile ? (failedFile.error ?? '附件上传失败，消息未发送') : '暂时无法确认是否发送成功'}</span>
      <button type="button" onClick={() => actions?.onRetryMessage?.(message.id)}>重试</button>
      <button type="button" className="link-button" onClick={() => actions?.onCancelMessage?.(message.id)}>放弃重试</button>
    </div>;
  }
  const uploading = message.files?.some(file => file.state === 'uploading');
  return <span className="message-status" role="status">
    {uploading ? '正在上传' : message.waiting ? '等待前一条消息' : '正在发送'}
  </span>;
}

export function MessageRow({ message, actions }: MessageRowProps) {
  const [expanded, setExpanded] = useState(false);
  const own = message.role === 'user';
  const assistant = message.role === 'assistant';
  const superseded = assistant && message.assistantState === 'superseded';
  const complete = assistant && message.assistantState === 'complete';
  return <div className={`message-row message-row--${own ? 'own' : 'other'}`} data-testid={`message-row-${own ? 'self' : 'assistant'}`}>
    {message.files?.map(file => <FilePreview key={file.id} attachment={file} />)}
    {(!own || message.text) && <article className={`message message--${message.role}${superseded ? ' message--superseded' : ''}`}
      aria-label={superseded ? '旧回复' : undefined} data-message-status={message.assistantState}>
      {superseded && <>
        <p className="message-status" aria-live="polite">已停止，正在根据你的新消息重新处理</p>
        <button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? '收起旧回复' : '展开旧回复'}
        </button>
      </>}
      {(!superseded || expanded) && (assistant ? <AssistantText text={message.text} /> : <p>{message.text}</p>)}
      {assistant && message.assistantState === 'streaming' && <p className="message-status" aria-live="polite">正在整理回复</p>}
      {assistant && message.assistantState === 'failed' && <p role="status">回复暂时未完成，请稍后查看。</p>}
      {complete && message.tts && <TtsControls messageId={message.id} tts={message.tts} onTtsAction={actions?.onTtsAction} />}
      {complete && message.confirmation && <ConfirmationCard confirmation={message.confirmation} onConfirm={actions?.onConfirm} />}
      {complete && message.memory && <MemoryCard memory={message.memory}
        {...(actions?.onEditMemory ? {onEdit:actions.onEditMemory} : {})}
        {...(actions?.onRetractMemory ? {onRetract:actions.onRetractMemory} : {})} />}
    </article>}
    {own && <Delivery message={message} actions={actions} />}
  </div>;
}
