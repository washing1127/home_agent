import { useEffect, useRef } from 'react';
import { AttachmentList } from '../attachments/AttachmentList';
import type { AssistantActivity, AttachmentModel, ChatMessage, PwaUiActions } from './types';
import { MessageRow } from './MessageRow';
import { Avatar } from './Avatar';

export interface ChatScreenProps {
  readonly messages: readonly ChatMessage[];
  readonly attachments?: readonly AttachmentModel[] | undefined;
  readonly actions?: Pick<PwaUiActions, 'onConfirm'|'onModifyConfirmation'|'onRetryAttachment'|'onRemoveAttachment'|'onTtsAction'|'onEditMemory'|'onRetractMemory'> | undefined;
  readonly memberName?: string;
  readonly memberAvatarUrl?: string | undefined;
  readonly assistantAvatarUrl?: string | undefined;
  readonly activity?: AssistantActivity | undefined;
}
export function ChatScreen({ messages, attachments = [], actions, memberName='我', memberAvatarUrl, assistantAvatarUrl, activity }: ChatScreenProps) {
  const end=useRef<HTMLDivElement>(null),lastMessageId=useRef<string|undefined>(undefined);
  useEffect(()=>{
    const latest=messages.at(-1);
    if(latest&&latest.id!==lastMessageId.current){
      end.current?.scrollIntoView?.({block:'end',behavior:latest.role==='user'?'auto':'smooth'});
      window.requestAnimationFrame?.(()=>{const scrolling=document.scrollingElement;if(scrolling)scrolling.scrollTop=scrolling.scrollHeight;});
    }
    lastMessageId.current=latest?.id;
  },[messages]);
  useEffect(()=>{if(activity)end.current?.scrollIntoView?.({block:'end',behavior:'smooth'});},[activity]);
  return <section className="chat-screen" aria-label="聊天内容">
    <div className="message-list" aria-live="off">{messages.map((message) => {const own=message.role==='user';const sender=own?{id:'self',displayName:memberName,avatarUrl:memberAvatarUrl,fallbackText:memberName.slice(0,1)||'我',kind:'member' as const}:{id:'assistant',displayName:'家庭助手',avatarUrl:assistantAvatarUrl,fallbackText:'家',kind:message.role==='system'?'system' as const:'assistant' as const};return <MessageRow key={message.id} message={message} sender={sender} isOwn={own} actions={actions}/>;})}</div>
    {activity?<div className="message-row message-row--other typing-row"><Avatar sender={{id:'assistant',displayName:'家庭助手',avatarUrl:assistantAvatarUrl,fallbackText:'家',kind:'assistant'}}/><div className="typing-indicator" role="status"><span className="typing-dots" aria-hidden="true"><i/><i/><i/></span><span>{activity==='reconnecting'?'正在重连…':activity==='retrying'?'正在重试…':'正在回复…'}</span></div><span/></div>:null}
    <AttachmentList attachments={attachments} actions={actions} />
    <div ref={end} className="chat-end" aria-hidden="true" />
  </section>;
}
