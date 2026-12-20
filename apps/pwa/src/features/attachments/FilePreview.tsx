import { useEffect, useState } from 'react';
import type { AttachmentModel } from '../chat/types';

export function FilePreview({ attachment }: { attachment: AttachmentModel }) {
  const { file, fileName } = attachment;
  const [url, setUrl] = useState<string>();
  const image = file && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type);
  const audio = file?.type.startsWith('audio/');
  useEffect(() => {
    if (!file || !(image || audio) || !URL.createObjectURL) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file, image, audio]);

  if (url && image) return <img className="photo-preview" src={url} alt={fileName} onError={() => setUrl(undefined)} />;
  if (url && audio) return <audio controls preload="none" src={url} aria-label={fileName} onError={() => setUrl(undefined)} />;
  return <span className="attachment-name">{fileName}</span>;
}
