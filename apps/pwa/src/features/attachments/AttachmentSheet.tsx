import { useEffect, useRef } from 'react';

export interface AttachmentSheetProps { readonly open: boolean; readonly onClose: () => void; readonly onSelect: (file: File) => void; }
const pickers = [
  { label: '拍照', accept: 'image/*', capture: 'environment' },
  { label: '从相册选择', accept: 'image/jpeg,image/png,image/webp' },
  { label: '选择 PDF', accept: 'application/pdf' },
  { label: '选择音频', accept: 'audio/*' },
] as const;

export function AttachmentSheet({ open, onClose, onSelect }: AttachmentSheetProps) {
  const opener=useRef<HTMLElement|null>(null),firstAction=useRef<HTMLButtonElement|null>(null),inputs=useRef<Array<HTMLInputElement|null>>([]);
  useEffect(()=>{
    if(open){
      opener.current=document.activeElement as HTMLElement;
      firstAction.current?.focus();
    }else opener.current?.focus();
  },[open]);
  if(!open)return null;
  return <dialog open className="attachment-sheet" aria-label="添加附件" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();onClose();}}}><strong>添加附件</strong><div className="attachment-sheet-options">{pickers.map((picker,index)=><div key={picker.label}><button ref={index===0?firstAction:undefined} type="button" onClick={()=>inputs.current[index]?.click()}>{picker.label}</button><input ref={node=>{inputs.current[index]=node;}} className="sr-only" type="file" accept={picker.accept} {...('capture'in picker?{capture:picker.capture}: {})} onChange={event=>{const file=event.currentTarget.files?.[0];if(file){onSelect(file);onClose();}}}/></div>)}</div><button type="button" onClick={onClose}>取消</button></dialog>;
}
