// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ChatComposer } from './ChatComposer';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('records microphone audio as an attachment and always releases the track', async () => {
  const stopTrack = vi.fn();
  const onAddAttachment = vi.fn();
  const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(async () => stream) } });
  class Recorder {
    static instance: Recorder;
    state: RecordingState = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: ((event: BlobEvent) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor(readonly stream: MediaStream) { Recorder.instance = this; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['voice'], { type: this.mimeType }) } as BlobEvent); this.onstop?.(); }
  }
  vi.stubGlobal('MediaRecorder', Recorder);

  render(<ChatComposer onAddAttachment={onAddAttachment} />);
  fireEvent.click(screen.getByRole('button', { name: '开始录音' }));
  await screen.findByRole('button', { name: '停止录音' });
  fireEvent.click(screen.getByRole('button', { name: '停止录音' }));

  await waitFor(() => expect(onAddAttachment).toHaveBeenCalledOnce());
  expect(onAddAttachment.mock.calls[0]?.[0]).toMatchObject({ name: expect.stringMatching(/^录音-.*\.webm$/), type: 'audio/webm' });
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(screen.getByText('录音已准备上传')).toBeDefined();
});

test('shows a safe fallback when microphone capture is unavailable', async () => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  render(<ChatComposer />);
  fireEvent.click(screen.getByRole('button', { name: '开始录音' }));
  expect((await screen.findByRole('alert')).textContent).toContain('当前浏览器无法录音');
});
