import { useEffect, useRef, useState } from 'react';

export async function cropAvatarImageBlob(file: Blob): Promise<Blob> {
  const image = await createImageBitmap(file);
  try {
    const side = Math.min(image.width, image.height), sx = (image.width - side) / 2, sy = (image.height - side) / 2;
    const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 512;
    const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas unavailable');
    context.drawImage(image, sx, sy, side, side, 0, 0, 512, 512);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Avatar encoding failed')), 'image/webp', 0.86));
  } finally { image.close(); }
}

export function AvatarEditor({ onChange }: { readonly onChange: (target: 'self' | 'assistant', file: File) => void }) {
  const [previews, setPreviews] = useState<Partial<Record<'self' | 'assistant', string>>>({});
  const previewUrls = useRef(new Set<string>());
  useEffect(() => () => previewUrls.current.forEach(url => URL.revokeObjectURL(url)), []);
  const picker = (target: 'self' | 'assistant', label: string) => <label className="avatar-picker">{previews[target] ? <img src={previews[target]} alt="本地头像预览" /> : null}{label}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { const file = event.currentTarget.files?.[0]; if (file) { const url=URL.createObjectURL(file);previewUrls.current.add(url);setPreviews(current=>{const old=current[target];if(old){URL.revokeObjectURL(old);previewUrls.current.delete(old);}return{...current,[target]:url};}); onChange(target, file); } }} /></label>;
  return <div className="settings-picker" aria-label="修改头像">{picker('self', '我的头像')}{picker('assistant', '助手头像')}</div>;
}
