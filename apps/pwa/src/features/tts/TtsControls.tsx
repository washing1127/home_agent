import type { PwaUiActions, TtsModel } from '../chat/types';
import { ChatIcon } from '../chat/ChatIcon';

export interface TtsControlsProps {
  readonly messageId: string;
  readonly tts: TtsModel;
  readonly onTtsAction?: PwaUiActions['onTtsAction'] | undefined;
}

export function TtsControls({ messageId, tts, onTtsAction }: TtsControlsProps) {
  if (tts.status === 'preparing') return <p className="tts-state" aria-live="polite">正在准备语音</p>;
  if (tts.status === 'failed') return <div className="tts-state" role="status">暂时无法播放，请稍后重试<button type="button" onClick={() => onTtsAction?.(messageId, 'request')}>重试播放</button></div>;
  if (tts.status === 'playing') return <div className="inline-actions"><button type="button" onClick={() => onTtsAction?.(messageId, 'pause')}>暂停播放</button><button type="button" onClick={() => onTtsAction?.(messageId, 'stop')}>停止播放</button></div>;
  if (tts.status === 'paused') return <div className="inline-actions"><button type="button" onClick={() => onTtsAction?.(messageId, 'resume')}>继续播放</button><button type="button" onClick={() => onTtsAction?.(messageId, 'stop')}>停止播放</button></div>;
  return <button type="button" className="tts-play" aria-label="播放回复" onClick={() => onTtsAction?.(messageId, 'request')}>
    <ChatIcon name="speaker" />
  </button>;
}
