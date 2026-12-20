// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { SafeError } from '@home-health/contracts';
import { commitAvatarUpload, commitMemoryUpdate, connectionAfterNetworkChange, messageModel, messageModels, startConnectivityPolling, startReconnectPolling, startTtsAudio } from './AppRuntime';

afterEach(()=>vi.useRealTimers());

test('keeps the previously saved avatar visible but propagates replacement failure', async () => {
  const previous = { memberAvatar: { id: '018f47bb-3c22-7c21-8f34-1234567890ab', purpose: 'member' as const, contentUrl: '/old.webp?v=1', version: 1 }, assistantAvatar: null, fontScale: 'system' as const, version: 1 };
  await expect(commitAvatarUpload(previous, Promise.reject(new Error('offline')))).rejects.toThrow('offline');
});

test('refreshes the current memory version after an optimistic concurrency conflict', async () => {
  const current={id:'20000000-0000-7000-8000-000000000301',status:'active' as const,version:3,summary:'当前版本',editMode:'fields' as const,fields:[]};
  const refresh=vi.fn(async()=>current);
  await expect(commitMemoryUpdate(Promise.reject(new SafeError({code:'STATE_CONFLICT',category:'conflict',retryable:false,userMessage:'内容已经变化，请重新确认。'})),refresh)).resolves.toEqual({view:current,conflicted:true});
  expect(refresh).toHaveBeenCalledOnce();
});

test('maps server confirmation cards into authoritative UI state', () => {
  const model = messageModel({
    id: '018f47bb-3c22-7c21-8f34-1234567890ab', sequenceNo: '2', role: 'assistant',
    createdAt: '2026-09-20T10:00:00.000Z', content: { kind: 'text', text: '请确认这条记录' },
    attachments: [], deliveryState: 'saved', assistantState: 'complete',
    cards: [{ kind: 'confirmation', confirmation: { id: '018f47bb-3c22-7c21-8f34-1234567890ac', entityVersion: '3', status: 'confirmed', summary: '青霉素过敏', about: '王阿姨', editFields: [] } }],
  });
  expect(model.createdAt).toBe('2026-09-20T10:00:00.000Z');
  expect(model.confirmation).toEqual({ id: '018f47bb-3c22-7c21-8f34-1234567890ac', summary: '青霉素过敏', about: '王阿姨', editFields: [], status: 'approved' });
});

test('maps server memory cards into editable chat cards', () => {
  const model=messageModel({
    id:'018f47bb-3c22-7c21-8f34-1234567890ab',sequenceNo:'2',role:'assistant',createdAt:'2026-09-20T10:00:00.000Z',content:{kind:'text',text:'我记住了'},attachments:[],deliveryState:'saved',assistantState:'complete',
    cards:[{kind:'memory',memory:{id:'018f47bb-3c22-7c21-8f34-1234567890ac',entityVersion:'2',status:'active',summary:'喜欢清淡饮食',about:'王阿姨'}}],
  });
  expect(model.memory).toEqual({id:'018f47bb-3c22-7c21-8f34-1234567890ac',summary:'喜欢清淡饮食',about:'王阿姨',status:'active'});
});

test.each([
  ['pending','pending'],['withdrawn','retracted'],['rejected','rejected'],['superseded','superseded'],
] as const)('preserves non-active memory status %s', (serverStatus,uiStatus) => {
  const model=messageModel({id:'018f47bb-3c22-7c21-8f34-1234567890ab',sequenceNo:'2',role:'assistant',createdAt:'2026-09-20T10:00:00.000Z',content:{kind:'text',text:'记忆状态'},attachments:[],deliveryState:'saved',assistantState:'complete',cards:[{kind:'memory',memory:{id:'018f47bb-3c22-7c21-8f34-1234567890ac',entityVersion:'2',status:serverStatus,summary:'虚构记忆',about:'王阿姨'}}]});
  expect(model.memory?.status).toBe(uiStatus);
});

test('renders newest-first API pages in chronological chat order', () => {
  const base = { createdAt: '2026-09-20T10:00:00.000Z', attachments: [], deliveryState: 'saved' as const };
  const messages = messageModels([
    { ...base, id: '018f47bb-3c22-7c21-8f34-1234567890ac', sequenceNo: '2', role: 'assistant' as const, content: { kind: 'text' as const, text: '回复' }, assistantState: 'complete' as const, cards: [] },
    { ...base, id: '018f47bb-3c22-7c21-8f34-1234567890ab', sequenceNo: '1', role: 'user' as const, content: { kind: 'text' as const, text: '提问' } },
  ]);
  expect(messages.map(message => message.text)).toEqual(['提问', '回复']);
});

test('maps completed audio transcription into the attachment message text', () => {
  const mapped=messageModel({
    id:'018f47bb-3c22-7c21-8f34-1234567890ab',sequenceNo:'1',role:'user',createdAt:'2026-09-20T10:00:00.000Z',
    content:{kind:'attachments_only'},deliveryState:'saved',attachments:[{id:'018f47bb-3c22-7c21-8f34-1234567890ac',entityVersion:'2',fileName:'录音.webm',mediaType:'audio/webm',sizeBytes:1024,uploadState:'stored',processingState:'completed',extractedText:'虚构转写：早餐八点吃了一碗粥。'}],
  } as never);
  expect(mapped.text).toBe('语音转写：虚构转写：早餐八点吃了一碗粥。');
});

test('history retains the names and ids of every submitted attachment',()=>{
  const model=messageModel({
    id:'018f47bb-3c22-7c21-8f34-1234567890ab',sequenceNo:'1',role:'user',createdAt:'2026-09-20T10:00:00.000Z',
    content:{kind:'text',text:'早餐'},deliveryState:'saved',attachments:[{id:'018f47bb-3c22-7c21-8f34-1234567890ac',entityVersion:'2',fileName:'早餐.jpg',mediaType:'image/jpeg',sizeBytes:100,uploadState:'stored',processingState:'completed'}],
  });
  expect(model.text).toBe('早餐');
  expect(model.attachments).toMatchObject([{id:'018f47bb-3c22-7c21-8f34-1234567890ac',fileName:'早餐.jpg'}]);
});

test('polls while SSE is reconnecting and stops cleanly after recovery', async () => {
  vi.useFakeTimers();
  const refresh=vi.fn(async()=>undefined),stop=startReconnectPolling(refresh,3_000);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(refresh).toHaveBeenCalledTimes(3);
  stop();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(refresh).toHaveBeenCalledTimes(3);
});

test('network restoration remains reconnecting until SSE or refresh confirms recovery', () => {
  expect(connectionAfterNetworkChange(false)).toBe('offline');
  expect(connectionAfterNetworkChange(true)).toBe('reconnecting');
});

test('detects loss and restoration when the browser omits offline and online events', async () => {
  vi.useFakeTimers();
  const reachable = vi.fn<() => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const changed = vi.fn();
  const stop = startConnectivityPolling(reachable, changed, 3_000);

  await vi.advanceTimersByTimeAsync(3_000);
  expect(changed).toHaveBeenLastCalledWith(false);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(changed).toHaveBeenLastCalledWith(true);

  stop();
});

test('does not start overlapping fallback refreshes during repeated SSE failures', async () => {
  vi.useFakeTimers();
  let finish!:()=>void;
  const refresh=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),stop=startReconnectPolling(refresh,3_000);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(refresh).toHaveBeenCalledTimes(1);
  finish();await Promise.resolve();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(refresh).toHaveBeenCalledTimes(2);
  stop();
});

test('starts newly generated TTS immediately and restores ready state after every replay', async () => {
  const audio=new EventTarget() as EventTarget&{play:ReturnType<typeof vi.fn>};
  audio.play=vi.fn(async()=>undefined);
  const statuses:string[]=[];
  await startTtsAudio(audio as unknown as HTMLAudioElement,status=>statuses.push(status));
  expect(audio.play).toHaveBeenCalledOnce();
  expect(statuses).toEqual(['playing']);
  audio.dispatchEvent(new Event('ended'));
  audio.dispatchEvent(new Event('ended'));
  expect(statuses).toEqual(['playing','ready','ready']);
});

test.each(['image/png','application/pdf'])('attachment history %s does not expose internal extraction text', (mediaType) => {
  const model=messageModel({id:'018f47bb-3c22-7c21-8f34-1234567890ab',sequenceNo:'1',role:'user',createdAt:'2026-12-08T03:43:00.000Z',content:{kind:'attachments_only'},deliveryState:'saved',attachments:[{id:'018f47bb-3c22-7c21-8f34-1234567890ac',entityVersion:'1',fileName:'meal.png',mediaType,sizeBytes:100,uploadState:'stored',processingState:'completed',extractedText:'INTERNAL VISION DESCRIPTION'}]});
  expect(model.text).toBe('');
  expect(model.attachments?.[0]?.fileName).toBe('meal.png');
 });
