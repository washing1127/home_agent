import { SafeError } from '@home-health/contracts';
import { expect, test, vi } from 'vitest';
import { Outbox } from './Outbox';

function deferred<T>() {
  let resolve!: (value:T)=>void;
  const promise = new Promise<T>(finish => { resolve=finish; });
  return {promise, resolve};
}

const photo = new File(['test'], '早餐.jpg', { type:'image/jpeg' });
const pdf = new File(['test'], '记录.pdf', { type:'application/pdf' });
const ack = async () => ({message:{id:crypto.randomUUID()}});
const uploaded = async () => ({attachmentId:'image-1'});

test('先拍照再补文字：并行上传，提交不丢附件、不串下一条草稿，重连状态不提前提交',async()=>{
  const first=deferred<{attachmentId:string}>();
  const submit=vi.fn(ack);
  const box=new Outbox(vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({attachmentId:'pdf-1'}),submit,vi.fn());
  box.add(photo);
  box.add(pdf);
  box.send('早餐');
  box.send('牛奶只喝了一半');
  box.add(photo);
  await Promise.resolve();
  expect(box.snapshot().draft).toHaveLength(1);
  expect(box.snapshot().pending.map(m=>m.text)).toEqual(['早餐','牛奶只喝了一半']);
  expect(submit).not.toHaveBeenCalled();
  first.resolve({attachmentId:'image-1'});
  await vi.waitFor(()=>expect(submit).toHaveBeenCalledTimes(2));
  expect(submit).toHaveBeenNthCalledWith(1,{schemaVersion:1,text:'早餐',clientMessageKey:expect.any(String),attachmentIds:['image-1','pdf-1']},expect.any(AbortSignal));
  expect(submit).toHaveBeenNthCalledWith(2,{schemaVersion:1,text:'牛奶只喝了一半',clientMessageKey:expect.any(String)},expect.any(AbortSignal));
  expect(box.snapshot().draft).toHaveLength(1);
});

test('单张照片上传期间点发送，上传失败后重试同一附件，发送超时再重试同一条消息',async()=>{
  const upload=vi.fn().mockRejectedValueOnce(new Error()).mockImplementation(uploaded);
  const submit=vi.fn().mockRejectedValueOnce(new Error()).mockImplementation(ack);
  const box=new Outbox(upload,submit,vi.fn());
  box.add(photo);
  expect(box.send('')).toBe(true);
  expect(box.send('')).toBe(false);
  const key=box.snapshot().pending[0]!.id;
  await vi.waitFor(()=>expect(box.snapshot().pending[0]?.delivery).toBe('send_failed'));
  expect(submit).not.toHaveBeenCalled();
  box.retry(key);
  box.retry(key);
  await vi.waitFor(()=>expect(submit).toHaveBeenCalledTimes(1));
  expect(upload.mock.calls[1]![1]).toBe(upload.mock.calls[0]![1]);
  box.retry(key);
  await vi.waitFor(()=>expect(box.snapshot().pending).toHaveLength(0));
  expect(submit.mock.calls[1]![0]).toEqual({schemaVersion:1,clientMessageKey:key,attachmentIds:['image-1']});
  expect(submit.mock.calls[0]![0]).toEqual(submit.mock.calls[1]![0]);
  expect(upload).toHaveBeenCalledTimes(2);
});

test('登出后旧上传完成不能以新成员身份提交，旧发送回执也不能写入新成员历史', async()=>{
  const late=deferred<{attachmentId:string}>();
  const sent=deferred<{message:{id:string}}>();
  const submit=vi.fn(()=>sent.promise), saved=vi.fn();
  const box=new Outbox(()=>late.promise,submit,saved);
  box.send('甲');
  box.add(photo);
  box.send('');
  box.clear();
  box.add(pdf);
  late.resolve({attachmentId:'1'});
  sent.resolve({message:{id:'2'}});
  await late.promise;
  await sent.promise;
  expect(submit).toHaveBeenCalledOnce();
  expect(saved).not.toHaveBeenCalled();
  expect(box.snapshot().draft.map(f=>f.fileName)).toEqual(['记录.pdf']);
  expect(box.snapshot().pending).toEqual([]);
});

test('失败项阻止后续提交，放弃重试后继续',async()=>{
  const submit=vi.fn(ack);
  const box=new Outbox(async()=>{throw new Error();},submit,vi.fn());
  box.add(pdf);
  box.send('报告');
  box.send('下一条');
  await Promise.resolve();
  expect(submit).not.toHaveBeenCalled();
  box.cancel(box.snapshot().pending[0]!.id);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({text:'下一条'}),expect.any(AbortSignal));
});

test('回执丢失但历史消息已绑定附件时，去除本地副本并继续',async()=>{
  const submit=vi.fn().mockRejectedValueOnce(new Error()).mockImplementation(ack);
  const box=new Outbox(uploaded,submit,vi.fn());
  box.add(photo);
  box.send('');
  box.send('下一条');
  await vi.waitFor(()=>expect(box.snapshot().pending[0]?.delivery).toBe('send_failed'));
  expect(box.reconcile(new Set(['image-1']))[0]?.file).toBe(photo);
  await vi.waitFor(()=>expect(box.snapshot().pending).toHaveLength(0));
  expect(submit).toHaveBeenCalledTimes(2);
});

test('历史先于提交回执到达时保留照片，晚到的回执不重复添加消息',async()=>{
  const late=deferred<{message:{id:string}}>();
  const saved=vi.fn();
  const box=new Outbox(uploaded,()=>late.promise,saved);
  box.add(photo);
  box.send('早餐');
  await Promise.resolve();
  expect(box.reconcile(new Set(['another']))).toEqual([]);
  expect(box.reconcile(new Set(['image-1']))[0]?.file).toBe(photo);
  late.resolve({message:{id:'saved'}});
  await late.promise;
  expect(box.snapshot().pending).toEqual([]);
  expect(saved).not.toHaveBeenCalled();
});

test('一张成功一份失败时只重传失败文件，提交时保留原先顺序',async()=>{
  const upload=vi.fn().mockImplementationOnce(uploaded).mockRejectedValueOnce(new Error()).mockResolvedValue({attachmentId:'pdf-1'});
  const submit=vi.fn(ack);
  const box=new Outbox(upload,submit,vi.fn());
  box.add(photo);
  box.add(pdf);
  box.send('一起发送');
  await vi.waitFor(()=>expect(box.snapshot().pending[0]?.delivery).toBe('send_failed'));
  expect(submit).not.toHaveBeenCalled();
  box.retry(box.snapshot().pending[0]!.id);
  await vi.waitFor(()=>expect(submit).toHaveBeenCalledOnce());
  expect(upload).toHaveBeenCalledTimes(3);
  expect(upload.mock.calls[2]![1]).toBe(upload.mock.calls[1]![1]);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({attachmentIds:['image-1','pdf-1']}),expect.any(AbortSignal));
});

test.each(['上传','提交'])('%s时登录失效，清空本次会话且不再提交后续消息',async(step)=>{
  const invalid=vi.fn();
  const denied=async()=>{throw new SafeError({code:'AUTH_SESSION_INVALID',category:'permission',retryable:false,userMessage:'登录已失效'});};
  const submit=vi.fn(step==='提交'?denied:ack);
  const box=new Outbox(step==='上传'?denied:uploaded,submit,vi.fn(),invalid);
  box.add(photo);
  box.send('');
  box.send('下一条');
  box.add(pdf);
  await vi.waitFor(()=>expect(invalid).toHaveBeenCalledOnce(),{timeout:400});
  expect(submit).toHaveBeenCalledTimes(step==='提交'?1:0);
  expect(box.snapshot()).toEqual({draft:[],pending:[]});
});
