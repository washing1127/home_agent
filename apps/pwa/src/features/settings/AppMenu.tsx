import { useEffect, useRef, useState } from 'react';
import type { FontScale } from '@home-health/contracts';
import { FontScalePicker } from './FontScalePicker';
import { Avatar } from '../chat/Avatar';
import { AvatarEditor } from './AvatarEditor';

export interface AppMenuProps {
  readonly memberName?: string;
  readonly memberAvatarUrl?: string | undefined;
  readonly assistantAvatarUrl?: string | undefined;
  readonly fontScale: FontScale;
  readonly onFontScaleChange: (value: FontScale) => void;
  readonly onAvatarChange: (target: 'self' | 'assistant', file: File) => void;
  readonly onMemoryManage: () => void;
  readonly onFamilyManage?: () => void;
  readonly onLogout: () => void;
}

export function AppMenu(props: AppMenuProps) {
  const [open, setOpen] = useState(false), [panel, setPanel] = useState<'main' | 'font' | 'avatar'>('main');
  const trigger = useRef<HTMLButtonElement>(null), dialog = useRef<HTMLDialogElement>(null);
  const close = () => { setOpen(false); setPanel('main'); trigger.current?.focus(); };
  useEffect(() => { if (open) dialog.current?.querySelector<HTMLElement>('button,input')?.focus(); }, [open, panel]);
  return <div className="app-menu"><button ref={trigger} type="button" className="icon-button" aria-label="打开菜单" aria-expanded={open} onClick={() => setOpen(true)}>⋯</button>{open ? <dialog ref={dialog} open aria-label="家庭助手菜单" onCancel={event => { event.preventDefault(); close(); }} onKeyDown={event => { if (event.key === 'Escape') close(); }}>
    <div className="menu-heading"><strong>{panel === 'main' ? '设置' : panel === 'font' ? '调整字体大小' : '修改头像'}</strong><button type="button" className="icon-button" aria-label="关闭菜单" onClick={close}>×</button></div>
    {panel === 'main' && props.memberName && <p>{props.memberName}</p>}
    {panel === 'main' ? <nav aria-label="设置项目">
      <button type="button" onClick={() => setPanel('avatar')}>修改头像</button>
      <button type="button" onClick={() => setPanel('font')}>调整字体大小</button>
      <button type="button" onClick={()=>{props.onMemoryManage();close();}}>记忆管理</button>
      {props.onFamilyManage && <button type="button" onClick={()=>{close();props.onFamilyManage?.();}}>家庭管理</button>}
      <button type="button" onClick={props.onLogout}>退出登录</button>
    </nav> : null}
    {panel === 'font' ? <FontScalePicker value={props.fontScale} onChange={props.onFontScaleChange} /> : null}
    {panel === 'avatar' ? <>
      <div className="inline-actions">
        <Avatar sender={{id:'self',kind:'member',displayName:props.memberName??'我',fallbackText:props.memberName?.slice(0,1)||'我',avatarUrl:props.memberAvatarUrl}}/>
        <Avatar sender={{id:'assistant',kind:'assistant',displayName:'家庭助手',fallbackText:'家',avatarUrl:props.assistantAvatarUrl}}/>
      </div>
      <AvatarEditor onChange={props.onAvatarChange} />
    </> : null}
  </dialog> : null}</div>;
}
