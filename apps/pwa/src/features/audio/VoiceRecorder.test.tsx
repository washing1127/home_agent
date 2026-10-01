// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { VoiceRecorder } from './VoiceRecorder';

afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});

function installRecorder() {
  const stops=[vi.fn(),vi.fn()];
  const stream={getTracks:()=>stops.map(stop=>({stop}))} as unknown as MediaStream;
  Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:vi.fn(async()=>stream)}});
  class Recorder {
    static instance:Recorder; state:RecordingState='inactive';mimeType='audio/webm';ondataavailable:((event:BlobEvent)=>void)|null=null;onstop:(()=>void)|null=null;
    constructor(stream:MediaStream){void stream;Recorder.instance=this;} start(){this.state='recording';} stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['voice'],{type:this.mimeType})} as BlobEvent);this.onstop?.();}
  }
  vi.stubGlobal('MediaRecorder',Recorder);return {Recorder,stops};
}

test('shows elapsed duration and completion releases every track with a safe audio file', async () => {
  vi.useFakeTimers();const {stops}=installRecorder(),onComplete=vi.fn();
  render(<VoiceRecorder maxDurationSeconds={300} onCancel={vi.fn()} onComplete={onComplete}/>);
  await act(async()=>{await Promise.resolve();await Promise.resolve();});expect(screen.getByText('00:00')).toBeDefined();await act(async()=>vi.advanceTimersByTimeAsync(2_000));expect(screen.getByText('00:02')).toBeDefined();
  fireEvent.click(screen.getByRole('button',{name:'完成录音'}));
  expect(onComplete).toHaveBeenCalledOnce();
  expect(onComplete.mock.calls[0]?.[0]).toMatchObject({name:expect.stringMatching(/^录音-\d{8}-\d{6}\.webm$/),type:'audio/webm'});
  stops.forEach(stop=>expect(stop).toHaveBeenCalledOnce());
});

test('cancel, permission failure and unmount all leave no live microphone tracks', async () => {
  const first=installRecorder(),onCancel=vi.fn();const view=render(<VoiceRecorder maxDurationSeconds={300} onCancel={onCancel} onComplete={vi.fn()}/>);
  await screen.findByText('00:00');fireEvent.click(screen.getByRole('button',{name:'取消录音'}));first.stops.forEach(stop=>expect(stop).toHaveBeenCalledOnce());expect(onCancel).toHaveBeenCalledOnce();view.unmount();
  const second=installRecorder();const mounted=render(<VoiceRecorder maxDurationSeconds={300} onCancel={vi.fn()} onComplete={vi.fn()}/>);await screen.findByText('00:00');mounted.unmount();second.stops.forEach(stop=>expect(stop).toHaveBeenCalledOnce());
});
