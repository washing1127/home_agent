import { Component, createRef, useEffect, useRef } from 'react';
import { AttachmentList } from '../attachments/AttachmentList';
import type { AssistantActivity, AttachmentModel, ChatMessage, PwaUiActions } from './types';
import { MessageRow } from './MessageRow';

import type {HistoryAccess} from '../history/pages';
import {OlderMessages} from '../history/OlderMessages';

type ListProps=Pick<ChatScreenProps,'messages'|'actions'|'visible'> & {targetId?:string};

// Capture the actual DOM row immediately before React inserts a page above it.
// A user may have scrolled while the network request was in flight.
export class MessageList extends Component<ListProps> {
  private readonly list=createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate(previous:ListProps) {
    const first=previous.messages[0];
    const row=this.list.current?.firstElementChild;
    if (!first || !row || !this.props.visible || first.id===this.props.messages[0]?.id) return null;
    return {row,top:row.getBoundingClientRect().top};
  }

  override componentDidUpdate(_previous:ListProps,_state:unknown,anchor:{row:Element;top:number}|null) {
    if (anchor?.row.isConnected) {
      const delta=anchor.row.getBoundingClientRect().top-anchor.top;
      if (delta) window.scrollBy(0,delta);
    }
  }

  override render() {
    return <div ref={this.list} className="message-list" aria-live="off">
      {this.props.messages.map(message=><MessageRow key={message.id} message={message} highlighted={message.id===this.props.targetId} actions={this.props.actions}/>)}
    </div>;
  }
}

export interface ChatScreenProps {
  readonly history?: HistoryAccess | undefined;
  readonly visible?: boolean;
  readonly offline?: boolean;
  readonly messages: readonly ChatMessage[];
  readonly attachments?: readonly AttachmentModel[] | undefined;
  readonly processingFailures?: readonly AttachmentModel[] | undefined;
  readonly activity?: AssistantActivity | undefined;
  readonly actions?: PwaUiActions | undefined;
}
export function ChatScreen({ messages, history, visible=true, offline=false, attachments = [], processingFailures = [], actions, activity }: ChatScreenProps) {
  const end=useRef<HTMLDivElement>(null),lastMessageId=useRef<string|undefined>(undefined);
  const surface=useRef<HTMLElement>(null);
  const follow=useRef(true);
  useEffect(()=>{
    if (!visible) return;
    const track=()=>{
      const remaining=document.documentElement.scrollHeight-window.innerHeight-window.scrollY;
      follow.current=remaining<=96;
    };
    window.addEventListener('scroll',track,{passive:true});
    return ()=>window.removeEventListener('scroll',track);
  },[visible]);
  const lastDraftId = attachments.at(-1)?.id;
  useEffect(() => {
    if (lastDraftId && visible) end.current?.scrollIntoView?.({block:'end'});
  }, [lastDraftId]);
  useEffect(()=>{
    const latest=messages.at(-1);
    if(visible && latest && latest.id!==lastMessageId.current && (!lastMessageId.current || follow.current || latest.delivery!=='saved')){
      end.current?.scrollIntoView?.({block:'end',behavior:latest.role==='user'?'auto':'smooth'});
      window.requestAnimationFrame?.(()=>{const scrolling=document.scrollingElement;if(scrolling && end.current?.getClientRects().length)scrolling.scrollTop=scrolling.scrollHeight;});
    }
    lastMessageId.current=latest?.id;
  },[messages]);
  useEffect(()=>{if(activity && visible && follow.current)end.current?.scrollIntoView?.({block:'end',behavior:'smooth'});},[activity]);
  return <section ref={surface} className="chat-screen" aria-label="聊天内容">
    {visible && history?.cursor && <OlderMessages key={history.cursor} history={history} cursor={history.cursor} surface={surface} offline={offline}/>}
    <MessageList messages={messages} actions={actions} visible={visible}/>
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
