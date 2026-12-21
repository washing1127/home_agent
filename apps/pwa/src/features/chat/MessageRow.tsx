import { useId, useState } from 'react';
import { TtsControls } from '../tts/TtsControls';
import { FilePreview } from '../attachments/FilePreview';
import { AssistantText } from './AssistantText';
import { ChatIcon } from './ChatIcon';
import { MessageAttachments } from './MessageAttachments';
import type { ChatMessage, PwaUiActions } from './types';

const coverageNotice = '资料提示：部分历史资料未纳入本次分析，结论可能不完整；可缩小问题范围后再问。';

export const messageTime=(value:string|undefined):string|undefined=>{
 if(!value)return undefined;
 const date=new Date(value);if(!Number.isFinite(date.getTime()))return undefined;
 const parts=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
 const part=(type:string)=>parts.find(item=>item.type===type)?.value;
 return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
};

interface MessageRowProps {
  readonly highlighted?: boolean;
  readonly message: ChatMessage;
  readonly actions?: PwaUiActions | undefined;
}

function Delivery({ message, actions }: MessageRowProps) {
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

export function MessageRow({ message, actions, highlighted }: MessageRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const noticeId = useId();
  const own = message.role === 'user';
  const assistant = message.role === 'assistant';
  const superseded = assistant && message.assistantState === 'superseded';
  const complete = assistant && message.assistantState === 'complete';
  const suffix = '\n\n' + coverageNotice;
  const hasNotice = complete && message.text.endsWith(suffix);
  const text = hasNotice ? message.text.slice(0, -suffix.length) : message.text;
  const favorites=actions?.favorites;
  const starred=favorites?.selected.has(message.id) ?? false;
  const saving=favorites?.busy.has(message.id) ?? false;
  const starLabel=starred?'取消收藏':'收藏回复';
  const time = messageTime(message.createdAt);

  return <div aria-current={highlighted?'location':undefined} tabIndex={highlighted?-1:undefined}
    className={`message-row message-row--${own ? 'own' : 'other'}`} data-testid={`message-row-${own ? 'self' : 'assistant'}`}>
    {!superseded && (message.attachments?.length
      ? <MessageAttachments attachments={message.attachments} />
      : message.files?.map(file => <FilePreview key={file.id} attachment={file} />))}
    {(!own || text) && <article className={`message message--${message.role}${superseded ? ' message--superseded' : ''}`}
      aria-label={superseded ? '旧回复' : undefined} data-message-status={message.assistantState}>
      {superseded && <>
        <p className="message-status" aria-live="polite">已停止，正在根据你的新消息重新处理</p>
        <button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? '收起旧回复' : '展开旧回复'}
        </button>
      </>}
      {(!superseded || expanded) && (assistant ? <AssistantText text={text} /> : <p>{text}</p>)}
      {assistant && message.assistantState === 'failed' && <p role="status">回复暂时未完成，请稍后查看。</p>}
    </article>}
    <div className="message-footer">
      {complete && favorites && message.delivery==='saved' &&
        <button type="button" className="message-icon-button favorite-star" aria-label={starLabel}
          title={favorites.offline?'联网后可收藏或取消':starLabel} aria-pressed={starred}
          aria-busy={saving} disabled={saving || favorites.offline}
          onClick={()=>void favorites.save(message.id,!starred)}>
          <ChatIcon name={saving?'spinner':'star'} {...(saving?{className:'message-spinner'}:{})}/>
        </button>}
      {complete && message.tts && <TtsControls messageId={message.id} tts={actions?.playback?.get(message.id)??message.tts} onTtsAction={actions?.onTtsAction} />}
      {hasNotice && <button type="button" className="message-icon-button" aria-label="查看资料范围提示"
        title="部分历史资料未参与本次回答" aria-expanded={noticeOpen} aria-controls={noticeId}
        onClick={() => setNoticeOpen(value => !value)}><ChatIcon name="info" /></button>}
      {time && <time className="message-time" dateTime={message.createdAt}>{time}</time>}
      {!superseded && (message.delivery === 'saved'
        ? <span className="message-delivery message-delivery--saved" role="img" aria-label="消息已保存" title="消息已保存"><ChatIcon name="check" /></span>
        : <Delivery message={message} actions={actions} />)}
    </div>
    {favorites?.failed.has(message.id) && <span className="favorite-error" role="alert">收藏状态未确认，请再点一次星标重试。</span>}
    {hasNotice && noticeOpen && <p id={noticeId} className="message-coverage">{coverageNotice}</p>}
  </div>;
}
