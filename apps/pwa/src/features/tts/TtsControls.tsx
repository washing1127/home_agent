import type { PwaUiActions, TtsModel } from '../chat/types';
import { ChatIcon, type ChatIconName } from '../chat/ChatIcon';

export interface TtsControlsProps {
  readonly messageId: string;
  readonly tts: TtsModel;
  readonly onTtsAction?: PwaUiActions['onTtsAction'] | undefined;
}

export function TtsControls({ messageId, tts, onTtsAction }: TtsControlsProps) {
  const control=(label:string,icon:ChatIconName,action:'request'|'pause'|'resume'|'stop')=><button type="button" className="message-icon-button" aria-label={label} title={label} onClick={()=>onTtsAction?.(messageId,action)}><ChatIcon name={icon}/></button>;
  if (tts.status === 'preparing') return <span className="tts-state" role="status"><ChatIcon name="spinner" className="message-spinner"/><span className="sr-only">正在准备语音</span></span>;
  if (tts.status === 'failed') return <span className="tts-state tts-state--failed" role="status"><span className="sr-only">暂时无法播放，请稍后重试</span>{control('重试播放','retry','request')}</span>;
  if (tts.status === 'playing') return <div className="tts-actions">{control('暂停播放','pause','pause')}{control('停止播放','stop','stop')}</div>;
  if (tts.status === 'paused') return <div className="tts-actions">{control('继续播放','play','resume')}{control('停止播放','stop','stop')}</div>;
  return control('播放回复','speaker','request');
}
