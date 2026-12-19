// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,test,vi} from 'vitest';
import {TtsControls} from './TtsControls';
afterEach(cleanup);
test('ready replies have a speaker icon and an accessible playback name', () => {
  render(<TtsControls messageId="message-1" tts={{ status: 'ready' }} />);
  const button = screen.getByRole('button', { name: '播放回复' });
  expect(button.querySelector('svg[aria-hidden=true]')).not.toBeNull();
});
test.each([
 ['ready','播放回复','request'],['playing','暂停播放','pause'],['playing','停止播放','stop'],['paused','继续播放','resume'],['paused','停止播放','stop'],['failed','重试播放','request'],
] as const)('%s exposes %s as %s',(status,label,action)=>{const onTtsAction=vi.fn();render(<TtsControls messageId="message-1" tts={{status}} onTtsAction={onTtsAction}/>);fireEvent.click(screen.getByRole('button',{name:label}));expect(onTtsAction).toHaveBeenCalledWith('message-1',action);});
test('preparing is announced without playback controls',()=>{render(<TtsControls messageId="message-1" tts={{status:'preparing'}}/>);expect(screen.getByText('正在准备语音')).toBeDefined();expect(screen.queryByRole('button')).toBeNull();});
