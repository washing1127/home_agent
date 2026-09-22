import { useEffect, useRef, useState } from 'react';
import { AttachmentList } from '../attachments/AttachmentList';
import { ConfirmationCard } from '../confirmations/ConfirmationCard';
import { MemoryCard } from '../confirmations/MemoryCard';
import { TtsControls } from '../tts/TtsControls';
import type { AttachmentModel, ChatMessage, PwaUiActions } from './types';

export interface ChatScreenProps {
  readonly messages: readonly ChatMessage[];
  readonly attachments?: readonly AttachmentModel[] | undefined;
  readonly actions?: Pick<PwaUiActions, 'onConfirm' | 'onRetryAttachment' | 'onRemoveAttachment' | 'onTtsAction'> | undefined;
}

const deliveryLabel: Record<ChatMessage['delivery'], string> = {
  transient: '正在发送', saved: '已保存', send_failed: '未发送'
};

function MessageBubble({ message, actions }: { readonly message: ChatMessage; readonly actions?: ChatScreenProps['actions'] }) {
  const [expanded, setExpanded] = useState(false);
  const superseded = message.role === 'assistant' && message.assistantState === 'superseded';
  const complete = message.role === 'assistant' && message.assistantState === 'complete';

  return <article className={`message message--${message.role}${superseded ? ' message--superseded' : ''}`} aria-label={superseded ? '旧回复' : undefined} data-message-status={message.assistantState}>
    {superseded ? <>
      <p className="message-status" aria-live="polite">已停止，正在根据你的新消息重新处理</p>
      <button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>{expanded ? '收起旧回复' : '展开旧回复'}</button>
      {expanded ? <p>{message.text}</p> : null}
    </> : <>
      <p>{message.text}</p>
      <p className="message-status" aria-live={message.delivery === 'transient' ? 'polite' : undefined}>{deliveryLabel[message.delivery]}</p>
      {message.role === 'assistant' && message.assistantState === 'streaming' ? <p className="message-status" aria-live="polite">正在整理回复</p> : null}
      {message.role === 'assistant' && message.assistantState === 'failed' ? <p role="status">回复暂时未完成，请稍后查看。</p> : null}
      {complete && message.tts ? <TtsControls messageId={message.id} tts={message.tts} onTtsAction={actions?.onTtsAction} /> : null}
      {complete && message.confirmation ? <ConfirmationCard confirmation={message.confirmation} onConfirm={actions?.onConfirm} /> : null}
      {complete && message.memory ? <MemoryCard memory={message.memory} /> : null}
    </>}
  </article>;
}

export function ChatScreen({ messages, attachments = [], actions }: ChatScreenProps) {
  const end=useRef<HTMLDivElement>(null),nearBottom=useRef(true),lastMessageId=useRef<string|undefined>(undefined);
  useEffect(()=>{
    const update=()=>{nearBottom.current=window.scrollY+window.innerHeight>=document.documentElement.scrollHeight-80;};
    window.addEventListener('scroll',update,{passive:true});update();
    return()=>window.removeEventListener('scroll',update);
  },[]);
  useEffect(()=>{
    const latest=messages.at(-1);
    if(latest&&latest.id!==lastMessageId.current&&(nearBottom.current||latest.role==='user')&&typeof end.current?.scrollIntoView==='function')end.current.scrollIntoView({block:'end',behavior:latest.role==='user'?'auto':'smooth'});
    lastMessageId.current=latest?.id;
  },[messages]);
  return <section className="chat-screen" aria-label="聊天内容">
    <div className="message-list" aria-live="off">{messages.map((message) => <MessageBubble key={message.id} message={message} actions={actions} />)}</div>
    <AttachmentList attachments={attachments} actions={actions} />
    <div ref={end} aria-hidden="true" />
  </section>;
}
