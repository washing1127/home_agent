import { useId, useState } from 'react';
import { ConfirmationCard } from '../confirmations/ConfirmationCard';
import { MemoryCard } from '../confirmations/MemoryCard';
import { TtsControls } from '../tts/TtsControls';
import { Avatar } from './Avatar';
import { ChatIcon } from './ChatIcon';
import type { ChatMessage, PwaUiActions, SenderView } from './types';

export interface MessageRowProps { readonly message: ChatMessage; readonly sender: SenderView; readonly isOwn: boolean; readonly actions?: Pick<PwaUiActions, 'onConfirm'|'onModifyConfirmation'|'onTtsAction'|'onEditMemory'|'onRetractMemory'> | undefined; }
const deliveryLabel: Record<ChatMessage['delivery'], string> = { transient: '消息正在发送', saved: '消息已保存', send_failed: '消息未发送，请重试' };
const coverageNotice = '资料提示：部分历史资料未纳入本次分析，结论可能不完整；可缩小问题范围后再问。';

const messageTime=(value:string|undefined):string|undefined=>{
 if(!value)return undefined;
 const date=new Date(value);if(!Number.isFinite(date.getTime()))return undefined;
 const parts=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
 const part=(type:string)=>parts.find(item=>item.type===type)?.value;
 return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
};

export function MessageRow({ message, sender, isOwn, actions }: MessageRowProps) {
  const [expanded, setExpanded] = useState(false), superseded = message.role === 'assistant' && message.assistantState === 'superseded', complete = message.role === 'assistant' && message.assistantState === 'complete';
  const [noticeOpen,setNoticeOpen]=useState(false),noticeId=useId();
  const hasNotice=complete&&message.text.endsWith(`\n\n${coverageNotice}`);
  const text=hasNotice?message.text.slice(0,-(`\n\n${coverageNotice}`).length):message.text;
  const time=messageTime(message.createdAt);
  const bubble=<article className={`message message--${message.role}${superseded ? ' message--superseded' : ''}`} aria-label={superseded ? '旧回复' : undefined} data-message-status={message.assistantState}>
    {superseded ? <><p className="message-status" aria-live="polite">已停止，正在根据你的新消息重新处理</p><button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起旧回复' : '展开旧回复'}</button>{expanded ? <p>{message.text}</p> : null}{time?<time className="message-time" dateTime={message.createdAt}>{time}</time>:null}</> : <>
      <p>{text}</p>
      {message.role === 'assistant' && message.assistantState === 'failed' ? <p role="status">回复暂时未完成，请稍后查看。</p> : null}
      <div className="message-footer">
        {complete && message.tts ? <TtsControls messageId={message.id} tts={message.tts} onTtsAction={actions?.onTtsAction} /> : null}
        {hasNotice?<button type="button" className="message-icon-button" aria-label="查看资料范围提示" title="部分历史资料未参与本次回答" aria-expanded={noticeOpen} aria-controls={noticeId} onClick={()=>setNoticeOpen(value=>!value)}><ChatIcon name="info"/></button>:null}
        {time?<time className="message-time" dateTime={message.createdAt}>{time}</time>:null}
        <span className={`message-delivery message-delivery--${message.delivery}`} role="img" aria-label={deliveryLabel[message.delivery]} title={deliveryLabel[message.delivery]}><ChatIcon name={message.delivery==='saved'?'check':message.delivery==='send_failed'?'alert':'clock'}/></span>
      </div>
      {hasNotice&&noticeOpen?<p id={noticeId} className="message-coverage">{coverageNotice}</p>:null}
      {complete && message.confirmation ? <ConfirmationCard confirmation={message.confirmation} onConfirm={actions?.onConfirm} onModify={actions?.onModifyConfirmation} /> : null}
      {complete && message.memory ? <MemoryCard memory={message.memory} {...(actions?.onEditMemory?{onEdit:actions.onEditMemory}:{})} {...(actions?.onRetractMemory?{onRetract:actions.onRetractMemory}:{})}/> : null}
    </>}
  </article>;
  return <div className={`message-row message-row--${isOwn?'own':'other'}`} data-testid={`message-row-${isOwn?'self':'assistant'}`} data-avatar-column={isOwn?'right':'left'}>{isOwn?<><span />{bubble}<Avatar sender={sender}/></>:<><Avatar sender={sender}/>{bubble}<span /></>}</div>;
}
