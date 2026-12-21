import { useEffect, useRef, useState } from 'react';
import type { FontScale } from '@home-health/contracts';
import {VersionInfo} from './VersionInfo';
import { FontScalePicker } from './FontScalePicker';
import { Avatar } from '../chat/Avatar';
import { ChatIcon } from '../chat/ChatIcon';
import { AvatarEditor } from './AvatarEditor';
import { AttachmentSources } from '../attachments/AttachmentSources';
import { ScaleBar, type ScaleAccess } from '../scale/ScaleBar';

export interface AppMenuProps {
  readonly memberName?: string;
  readonly memberAvatarUrl?: string | undefined;
  readonly assistantAvatarUrl?: string | undefined;
  readonly fontScale: FontScale;
  readonly onFontScaleChange: (value: FontScale) => void;
  readonly onAvatarChange: (target: 'self' | 'assistant', file: File) => void;
  readonly onMemoryManage: () => void;
  readonly onFamilyManage?: () => void;
  readonly onHistory?: (view:'history'|'favorites') => void;
  readonly onAddAttachment?: ((file: File) => void) | undefined;
  readonly attachmentsDisabled?: boolean;
  readonly scale?: ScaleAccess | undefined;
  readonly offline?: boolean;
  readonly onLogout: () => void;
}

const titles = {main:'设置', font:'调整字体大小', avatar:'修改头像', scale:'称重',version:'版本信息'};

export function AppMenu(props: AppMenuProps) {
  const [panel, setPanel] = useState<keyof typeof titles | null>(null);
  const open = panel !== null;
  const trigger = useRef<HTMLButtonElement>(null), dialog = useRef<HTMLDialogElement>(null);
  const close = () => {
    setPanel(null);
    trigger.current?.focus({preventScroll:true});
  };

  useEffect(() => {
    if (!open) return;
    const dismiss = (event:PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !dialog.current?.contains(target) && !trigger.current?.contains(target)) setPanel(null);
    };
    document.addEventListener('pointerdown',dismiss);
    return () => document.removeEventListener('pointerdown',dismiss);
  }, [open]);

  useEffect(() => {
    if (!panel || !dialog.current) return;
    dialog.current.scrollTop = 0;
    dialog.current.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
  }, [panel]);

  return <div className="app-menu">
    <button ref={trigger} type="button" className="icon-button" aria-label="打开菜单" aria-haspopup="dialog"
      aria-expanded={open} onClick={() => setPanel(open ? null : 'main')}>⋯</button>
    <dialog ref={dialog} open={open} aria-label="家庭助手菜单"
      onCancel={event => { event.preventDefault(); close(); }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close(); } }}>
      {panel && <div className="menu-heading">
        {panel !== 'main' && <button type="button" className="icon-button" aria-label="返回菜单" onClick={()=>setPanel('main')}>
          <ChatIcon name="back"/>
        </button>}
        <strong>{titles[panel]}</strong>
        {panel === 'main' && props.memberName && <span className="menu-member">{props.memberName}</span>}
        <button type="button" className="icon-button" aria-label="关闭菜单" onClick={close}>×</button>
      </div>}
      {panel === 'main' && <>
        <AttachmentSources disabled={!!props.attachmentsDisabled} onSelect={file=>{ close(); props.onAddAttachment?.(file); }}/>
        <button className="menu-item" type="button" onClick={()=>{ close(); props.onHistory?.('history'); }}>
          <ChatIcon name="history"/>历史对话
        </button>
        <button className="menu-item" type="button" onClick={()=>{ close(); props.onHistory?.('favorites'); }}>
          <ChatIcon name="star"/>收藏对话
        </button>
      </>}
      {props.scale && <ScaleBar {...props.scale} offline={!!props.offline}
        mode={panel === 'main' ? 'entry' : panel === 'scale' ? 'panel' : 'hidden'}
        onOpen={()=>setPanel('scale')}/>}
      {panel === 'main' && <nav aria-label="设置项目">
        <button type="button" onClick={() => setPanel('avatar')}>修改头像</button>
        <button type="button" onClick={() => setPanel('font')}>调整字体大小</button>
        <button type="button" onClick={()=>{ props.onMemoryManage(); close(); }}>记忆管理</button>
        {props.onFamilyManage && <button type="button" onClick={()=>{ close(); props.onFamilyManage?.(); }}>家庭管理</button>}
        <button type="button" onClick={()=>setPanel('version')}>版本信息</button>
        <button type="button" onClick={props.onLogout}>退出登录</button>
      </nav>}
      {panel === 'version' && <VersionInfo offline={!!props.offline}/>}
      {panel === 'font' && <FontScalePicker value={props.fontScale} onChange={props.onFontScaleChange} />}
      {panel === 'avatar' && <>
        <div className="inline-actions">
          <Avatar sender={{id:'self',kind:'member',displayName:props.memberName??'我',fallbackText:props.memberName?.slice(0,1)||'我',avatarUrl:props.memberAvatarUrl}}/>
          <Avatar sender={{id:'assistant',kind:'assistant',displayName:'家庭助手',fallbackText:'家',avatarUrl:props.assistantAvatarUrl}}/>
        </div>
        <AvatarEditor onChange={props.onAvatarChange} />
      </>}
    </dialog>
  </div>;
}
