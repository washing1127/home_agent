// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ChatComposer } from './ChatComposer';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('orders plus, text input, recording and send while attachment cancellation preserves the draft', () => {
  render(<ChatComposer />);
  const controls=[screen.getByRole('button',{name:'添加附件'}),screen.getByRole('textbox',{name:'消息'}),screen.getByRole('button',{name:'开始录音'}),screen.getByRole('button',{name:'发送'})];
  expect(controls.map(control=>control.getAttribute('data-composer-control'))).toEqual(['attachment','text','record','send']);
  fireEvent.change(controls[1]!,{target:{value:'保留这段草稿'}});fireEvent.click(controls[0]!);fireEvent.click(screen.getByRole('button',{name:'取消'}));
  expect((screen.getByRole('textbox',{name:'消息'}) as HTMLTextAreaElement).value).toBe('保留这段草稿');
});

test('accepts a requested draft without sending it automatically', () => {
  const onSend = vi.fn();
  render(<ChatComposer requestedDraft="我想修改这条记忆：复杂记忆" onSend={onSend} />);
  expect((screen.getByRole('textbox', { name: '消息' }) as HTMLTextAreaElement).value).toBe('我想修改这条记忆：复杂记忆');
  expect(onSend).not.toHaveBeenCalled();
});

test('sends with Enter while Shift+Enter and IME confirmation keep editing', () => {
  const onSend = vi.fn();
  render(<ChatComposer onSend={onSend} />);
  const input = screen.getByRole('textbox', { name: '消息' });

  fireEvent.change(input, { target: { value: '第一行' } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', shiftKey: true });
  expect(onSend).not.toHaveBeenCalled();
  expect((input as HTMLTextAreaElement).value).toBe('第一行');

  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', isComposing: true });
  expect(onSend).not.toHaveBeenCalled();
  expect((input as HTMLTextAreaElement).value).toBe('第一行');

  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
  expect(onSend).toHaveBeenCalledOnce();
  expect(onSend).toHaveBeenCalledWith('第一行');
  expect((input as HTMLTextAreaElement).value).toBe('');
});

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
  await screen.findByRole('button', { name: '完成录音' });
  fireEvent.click(screen.getByRole('button', { name: '完成录音' }));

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
