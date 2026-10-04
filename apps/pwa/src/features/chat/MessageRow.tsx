import { useState } from 'react';
import { ConfirmationCard } from '../confirmations/ConfirmationCard';
import { MemoryCard } from '../confirmations/MemoryCard';
import { TtsControls } from '../tts/TtsControls';
import { Avatar } from './Avatar';
import type { ChatMessage, PwaUiActions, SenderView } from './types';

export interface MessageRowProps { readonly message: ChatMessage; readonly sender: SenderView; readonly isOwn: boolean; readonly actions?: Pick<PwaUiActions, 'onConfirm'|'onModifyConfirmation'|'onTtsAction'|'onEditMemory'|'onRetractMemory'> | undefined; }
const deliveryLabel: Record<ChatMessage['delivery'], string> = { transient: '正在发送', saved: '已保存', send_failed: '未发送' };

export function MessageRow({ message, sender, isOwn, actions }: MessageRowProps) {
  const [expanded, setExpanded] = useState(false), superseded = message.role === 'assistant' && message.assistantState === 'superseded', complete = message.role === 'assistant' && message.assistantState === 'complete';
  const bubble=<article className={`message message--${message.role}${superseded ? ' message--superseded' : ''}`} aria-label={superseded ? '旧回复' : undefined} data-message-status={message.assistantState}>
    {!isOwn ? <p className="message-sender">{sender.displayName}</p> : null}
    {superseded ? <><p className="message-status" aria-live="polite">已停止，正在根据你的新消息重新处理</p><button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起旧回复' : '展开旧回复'}</button>{expanded ? <p>{message.text}</p> : null}</> : <><p>{message.text}</p><p className="message-status" aria-live={message.delivery === 'transient' ? 'polite' : undefined}>{deliveryLabel[message.delivery]}</p>{message.role === 'assistant' && message.assistantState === 'streaming' ? <p className="message-status" aria-live="polite">正在整理回复</p> : null}{message.role === 'assistant' && message.assistantState === 'failed' ? <p role="status">回复暂时未完成，请稍后查看。</p> : null}{complete && message.tts ? <TtsControls messageId={message.id} tts={message.tts} onTtsAction={actions?.onTtsAction} /> : null}{complete && message.confirmation ? <ConfirmationCard confirmation={message.confirmation} onConfirm={actions?.onConfirm} onModify={actions?.onModifyConfirmation} /> : null}{complete && message.memory ? <MemoryCard memory={message.memory} {...(actions?.onEditMemory?{onEdit:actions.onEditMemory}:{})} {...(actions?.onRetractMemory?{onRetract:actions.onRetractMemory}:{})}/> : null}</>}
  </article>;
  return <div className={`message-row message-row--${isOwn?'own':'other'}`} data-testid={`message-row-${isOwn?'self':'assistant'}`} data-avatar-column={isOwn?'right':'left'}>{isOwn?<><span />{bubble}<Avatar sender={sender}/></>:<><Avatar sender={sender}/>{bubble}<span /></>}</div>;
}
