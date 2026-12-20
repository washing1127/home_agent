import { useEffect, useRef } from 'react';
import { AttachmentList } from '../attachments/AttachmentList';
import type { AssistantActivity, AttachmentModel, ChatMessage, PwaUiActions } from './types';
import { MessageRow } from './MessageRow';

export interface ChatScreenProps {
  readonly messages: readonly ChatMessage[];
  readonly attachments?: readonly AttachmentModel[] | undefined;
  readonly processingFailures?: readonly AttachmentModel[] | undefined;
  readonly activity?: AssistantActivity | undefined;
  readonly actions?: PwaUiActions | undefined;
}
export function ChatScreen({ messages, attachments = [], processingFailures = [], actions, activity }: ChatScreenProps) {
  const end=useRef<HTMLDivElement>(null),lastMessageId=useRef<string|undefined>(undefined);
  const lastDraftId = attachments.at(-1)?.id;
  useEffect(() => {
    if (lastDraftId) end.current?.scrollIntoView?.({block:'end'});
  }, [lastDraftId]);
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
    <div className="message-list" aria-live="off">{messages.map(message=>
      <MessageRow key={message.id} message={message} actions={actions}/>
    )}</div>
    {activity && <div className="message-row message-row--other typing-row">
      <div className="typing-indicator" role="status">
        <span className="typing-dots" aria-hidden="true"><i/><i/><i/></span>
        <span>{activity === 'reconnecting' ? '正在重连…' : activity === 'retrying' ? '正在重试…' : '正在回复…'}</span>
      </div>
    </div>}
    {processingFailures.map(file=><div className="attachment" key={file.id}>
      <span className="attachment-name">{file.fileName}</span><span>{file.error}</span>
    </div>)}
    <AttachmentList attachments={attachments} actions={actions} />
    <div ref={end} className="chat-end" aria-hidden="true" />
  </section>;
}
