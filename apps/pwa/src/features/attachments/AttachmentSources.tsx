import { useRef } from 'react';
import { ChatIcon } from '../chat/ChatIcon';

const sources = [
  { icon: 'album', label: '相册', accept: 'image/jpeg,image/png,image/webp' },
  { icon: 'file', label: '文件', accept: 'application/pdf' },
  { icon: 'audio', label: '录音', accept: 'audio/*' },
] as const;

interface AttachmentSourcesProps {
  disabled: boolean;
  onSelect: (file: File) => void;
}

export function AttachmentSources({ disabled, onSelect }: AttachmentSourcesProps) {
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  return <div className="attachment-sources" role="group" aria-label="选择附件">
    {sources.map(({ icon, label, accept }, index) => <div key={icon}>
      <button type="button" disabled={disabled} onClick={() => inputs.current[index]?.click()}>
        <ChatIcon name={icon}/>{label}
      </button>
      <input ref={node => { inputs.current[index] = node; }} hidden type="file" accept={accept}
        disabled={disabled} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) onSelect(file);
        }} />
    </div>)}
  </div>;
}
