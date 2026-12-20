import { SafeError } from '@home-health/contracts';
import type { ApiClient } from '../api/http-client';
import type { AttachmentModel, ChatMessage } from '../features/chat/types';

type Upload = (file: File, key: string, signal: AbortSignal) => Promise<{ attachmentId: string; mediaType?: string }>;
type Submit = (input: Parameters<ApiClient['submitMessage']>[0], signal: AbortSignal) => Promise<{message:{id:string}}>;
type UploadItem = AttachmentModel & {file:File; controller:AbortController};
type Entry = {
  id:string;
  text:string;
  files:UploadItem[];
  state:'waiting'|'sending'|'failed';
  controller:AbortController;
};

export class Outbox {
  private draft: UploadItem[] = [];
  private queue: Entry[] = [];
  private view: {draft:readonly AttachmentModel[]; pending:readonly ChatMessage[]} = {draft:[],pending:[]};
  private listeners = new Set<()=>void>();

  constructor(
    private upload: Upload,
    private submit: Submit,
    private saved: (message: ChatMessage) => void,
    private sessionInvalid?: () => void,
  ) {}

  private sessionExpired(error: unknown) {
    if (!(error instanceof SafeError && error.code === 'AUTH_SESSION_INVALID')) return false;
    this.clear();
    this.sessionInvalid?.();
    return true;
  }

  subscribe = (listen:()=>void) => {
    this.listeners.add(listen);
    return () => { this.listeners.delete(listen); };
  };
  snapshot = () => this.view;

  private publish() {
    this.view = {
      draft: [...this.draft],
      pending: this.queue.map(({id,text,files,state},index) => ({
        id, text, role:'user', files:[...files],
        delivery: state==='failed' ? 'send_failed' : 'transient',
        ...(index>0 ? {waiting:true} : {}),
      })),
    };
    this.listeners.forEach(listen => listen());
  }

  add(file:File) {
    if (this.draft.length>=10) return false;
    const item:UploadItem={id:crypto.randomUUID(),file,fileName:file.name,state:'uploading',controller:new AbortController()};
    this.draft.push(item);
    this.publish();
    void this.transfer(item);
    return true;
  }

  private async transfer(item:UploadItem) {
    const {signal}=item.controller;
    let next: UploadItem;
    try {
      const result=await this.upload(item.file,item.id,signal);
      next={...item,state:'stored',serverId:result.attachmentId,mediaType:result.mediaType ?? item.file.type};
    } catch (error) {
      if (signal.aborted || this.sessionExpired(error)) return;
      const reason = error instanceof SafeError ? error.userMessage : '';
      next = {...item, state: 'failed', error: reason ? '上传失败，' + reason : '上传失败'};
    }
    if (signal.aborted) return;
    // While the request was in flight the file may have moved from draft to a message.
    const entry=this.queue.find(message=>message.files.includes(item));
    const files=entry?.files ?? this.draft;
    const index=files.indexOf(item);
    if(index<0)return;
    files[index]=next;
    if (entry && next.state==='failed') entry.state='failed';
    this.drain();
  }

  private restart(files:UploadItem[], only?:string) {
    files.forEach((file,index)=>{
      if(file.state!=='failed' || (only && file.id!==only))return;
      const next:UploadItem={file:file.file,fileName:file.fileName,id:file.id,state:'uploading',controller:new AbortController()};
      files[index]=next;
      void this.transfer(next);
    });
  }

  retryDraft(id:string) {
    const item=this.draft.find(file=>file.id===id);
    if(!item || item.state!=='failed')return;
    this.restart(this.draft,id);
    this.publish();
  }

  remove(id:string) {
    this.draft.find(file=>file.id===id)?.controller.abort();
    this.draft=this.draft.filter(file=>file.id!==id);
    this.publish();
  }

  send(text:string) {
    if ((!text && !this.draft.length) || this.draft.some(file=>file.state==='failed')) return false;
    this.queue.push({id:crypto.randomUUID(),text,files:this.draft,state:'waiting',controller:new AbortController()});
    this.draft=[];
    this.drain();
    return true;
  }

  retry(id:string) {
    const entry=this.queue.find(item=>item.id===id);
    if(entry?.state!=='failed')return;
    entry.state='waiting';
    this.restart(entry.files);
    this.drain();
  }

  cancel(id:string) {
    const item=this.queue.find(entry=>entry.id===id);
    if(!item || item.state==='sending')return;
    item.controller.abort();
    item.files.forEach(file=>file.controller.abort());
    this.queue=this.queue.filter(entry=>entry!==item);
    this.drain();
  }

  private drain() {
    const head=this.queue[0];
    if (head?.state==='waiting' && head.files.every(file=>file.state==='stored' && file.serverId)) {
      head.state='sending';
      void this.commit(head);
    }
    this.publish();
  }

  private async commit(entry:Entry) {
    const {id,text,files,controller:{signal}}=entry;
    const attachmentIds=files.map(file=>file.serverId!);
    let result: Awaited<ReturnType<Submit>>;
    try {
      result = await this.submit({
        schemaVersion: 1, clientMessageKey: id,
        ...(text ? { text } : {}),
        ...(files.length ? { attachmentIds } : {}),
      }, signal);
    } catch (error) {
      if (signal.aborted || this.sessionExpired(error)) return;
      entry.state = 'failed';
      this.publish();
      return;
    }
    if (signal.aborted) return;
    this.queue.shift();
    const attachments = files.map(file => ({
      id: file.serverId!, fileName: file.fileName, mediaType: file.mediaType || file.file.type,
    }));
    this.saved({id:result.message.id,role:'user',text,delivery:'saved',attachments});
    this.drain();
  }

  // A history update can arrive before the POST acknowledgement or after a lost reply.
  reconcile(committed:ReadonlySet<string>): readonly AttachmentModel[] {
    const head=this.queue[0];
    if(!head?.files.length || !head.files.every(file=>file.serverId && committed.has(file.serverId)))return [];
    head.controller.abort();
    this.queue.shift();
    this.drain();
    return head.files;
  }

  clear() {
    this.queue.forEach(item=>item.controller.abort());
    for(const item of [...this.draft,...this.queue.flatMap(entry=>entry.files)])item.controller.abort();
    this.queue=[];
    this.draft=[];
    this.publish();
  }
}
