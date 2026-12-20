// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ApiClient } from '../api/http-client';
import type { PwaUiActions } from '../features/chat/types';
import type { PwaUiModel } from './App';

type CapturedProps={model:PwaUiModel;actions:PwaUiActions};
const capture=vi.hoisted(()=>({props:undefined as CapturedProps|undefined,onEvent:undefined as ((event:unknown)=>void)|undefined}));
vi.mock('./App',()=>({App:(props:CapturedProps)=>{capture.props=props;return <div data-testid="runtime"/>;}}));
vi.mock('../api/sse-client',()=>({createSseClient:(options:{onEvent:(event:unknown)=>void})=>{capture.onEvent=options.onEvent;return{start:vi.fn(),stop:vi.fn()};}}));
vi.mock('../features/settings/AvatarEditor',()=>({cropAvatarImageBlob:async()=>new Blob(['avatar'],{type:'image/webp'})}));

import { AppRuntime } from './AppRuntime';

afterEach(()=>{cleanup();capture.props=undefined;capture.onEvent=undefined;});

test('a delayed submit acknowledgement cannot overwrite a completed snapshot',async()=>{
 let finishSend!:(value:unknown)=>void,completed=false;
 const pending=new Promise(resolve=>{finishSend=resolve;});
 const client={setCsrfToken:vi.fn(),getSession:vi.fn(async()=>session('成员甲','a')),getMessages:vi.fn(async()=>({items:completed?[{id:'reply',runId:'r',role:'assistant',content:{kind:'text',text:'回复已经完成'},attachments:[],assistantState:'complete'}]:[],hasMore:false})),getCurrentState:vi.fn(async()=>({conversation:{id:'c',processingVersion:completed?'2':'1',eventWatermark:'0',latestSequenceNo:'0'},activeRuns:[],attachments:[],confirmations:[]})),getUiPreferences:vi.fn(async()=>preferences('a',1)),isReachable:vi.fn(async()=>true),submitMessage:vi.fn(()=>pending)} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);
 await waitFor(()=>expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/a.webp'));
 await waitFor(()=>expect(capture.onEvent).toBeTypeOf('function'));
 let sending:unknown;act(()=>{sending=capture.props!.actions.onSend!('虚构问题');});
 completed=true;
 act(()=>capture.onEvent!({eventId:'1',eventType:'agent_run_progress',entityVersion:'2',payload:{runId:'r',status:'completed'}}));
 await waitFor(()=>expect(capture.props?.model.messages[0]?.text).toBe('回复已经完成'));
 await act(async()=>{finishSend({message:{id:'sent',originalText:'虚构问题'},run:{id:'r',status:'queued',processingVersion:'2'}});await sending;});
 expect(capture.props?.model.assistantActivity).toBeUndefined();
});

test('server activity is shown and a late send cannot restore it after logout',async()=>{
 let finishSend!:(value:unknown)=>void;
 const pending=new Promise(resolve=>{finishSend=resolve;});
 const client={setCsrfToken:vi.fn(),getSession:vi.fn(async()=>session('成员甲','a')),getMessages:vi.fn(async()=>({items:[],hasMore:false})),getCurrentState:vi.fn(async()=>({conversation:{id:'c',processingVersion:'1',eventWatermark:'0',latestSequenceNo:'0'},activeRuns:[{id:'run',processingVersion:'1',status:'calling_model',entityVersion:'1'}],attachments:[],confirmations:[]})),getUiPreferences:vi.fn(async()=>preferences('a',1)),isReachable:vi.fn(async()=>true),submitMessage:vi.fn(()=>pending),logout:vi.fn(async()=>undefined)} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);
 await waitFor(()=>expect(capture.props?.model.assistantActivity).toBe('replying'));
 let sending:unknown;
 act(()=>{sending=capture.props!.actions.onSend!('虚构消息');});
 await act(async()=>{await capture.props!.actions.onLogout!();});
 await act(async()=>{finishSend({message:{id:'late',originalText:'旧成员消息'},run:{status:'queued'}});await sending;});
 expect(capture.props?.model.assistantActivity).toBeUndefined();
 expect(capture.props?.model.messages).toEqual([]);
});

const session=(memberName:string,token:string)=>({memberName,deviceName:'手机',timezone:'Asia/Shanghai',features:['chat'],csrfToken:token.repeat(32)});
const preferences=(member:string,version:number)=>({memberAvatar:{id:`018f47bb-3c22-7c21-8f34-1234567890a${version}`,purpose:'member' as const,contentUrl:`/${member}.webp`,version},assistantAvatar:null,fontScale:'system' as const,version});

test('logout clears member-scoped state and ignores a previous member avatar response',async()=>{
  let resolveOldAvatar!:(value:ReturnType<typeof preferences>)=>void;
  const oldAvatar=new Promise<ReturnType<typeof preferences>>(resolve=>{resolveOldAvatar=resolve;});
  const memberA=session('成员甲','a'),memberB=session('成员乙','b');
  const client={
    setCsrfToken:vi.fn(),getSession:vi.fn(async()=>memberA),
    getMessages:vi.fn(async()=>({items:[],hasMore:false})),getCurrentState:vi.fn(async()=>{throw new Error('not needed');}),
    getUiPreferences:vi.fn().mockResolvedValueOnce(preferences('a',1)).mockResolvedValueOnce(preferences('b',2)),
    isReachable:vi.fn(async()=>true),logout:vi.fn(async()=>undefined),login:vi.fn(async()=>memberB),
    getMemory:vi.fn(async()=>({id:'20000000-0000-7000-8000-000000000301',status:'active' as const,version:1,summary:'甲的记忆',editMode:'fields' as const,fields:[]})),
    uploadAvatar:vi.fn(()=>oldAvatar),
  } as unknown as ApiClient;
  render(<AppRuntime client={client}/>);
  await waitFor(()=>expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/a.webp'));
  act(()=>{void capture.props!.actions.onEditMemory?.('20000000-0000-7000-8000-000000000301');});
  await waitFor(()=>expect(capture.props?.model.memoryEditor?.summary).toBe('甲的记忆'));
  act(()=>{void capture.props!.actions.onAvatarChange?.('self',new File(['a'],'a.png',{type:'image/png'}));});
  await act(async()=>{await capture.props!.actions.onLogout!();});
  expect(capture.props?.model.memoryEditor).toBeUndefined();
  expect(capture.props?.model.uiPreferences?.memberAvatar).toBeNull();
  await act(async()=>{await capture.props!.actions.onLogin!('member-b');});
  await waitFor(()=>expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/b.webp'));
  await act(async()=>{resolveOldAvatar(preferences('late-a',3));await Promise.resolve();await Promise.resolve();});
  expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/b.webp');
});

test('activity survives failed and empty refreshes but ends on authoritative terminal progress',async()=>{
 let mode='working';
 const getRun=vi.fn(async()=>({id:'r',processingVersion:'1',entityVersion:'2',status:'calling_model'}));
 const client={setCsrfToken:vi.fn(),getSession:async()=>session('甲','a'),getMessages:async()=>({items:[],hasMore:false}),getUiPreferences:async()=>preferences('a',1),isReachable:async()=>true,getRun,getCurrentState:vi.fn(async()=>{if(mode==='failed')throw new Error('network');return{conversation:{id:'c',processingVersion:'1',eventWatermark:'0',latestSequenceNo:'0'},activeRuns:mode==='working'?[{id:'r',processingVersion:'1',entityVersion:'1',status:'queued'}]:[],attachments:[],confirmations:[]};})} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);await waitFor(()=>expect(capture.props?.model.assistantActivity).toBe('replying'));
 mode='failed';await act(async()=>capture.onEvent!({eventId:'1',eventType:'agent_run_progress',entityVersion:'2',payload:{runId:'r',status:'calling_model'}}));
 expect(capture.props?.model.assistantActivity).toBe('replying');
 mode='empty';await act(async()=>capture.onEvent!({eventId:'2',eventType:'agent_run_progress',entityVersion:'3',payload:{runId:'r',status:'composing_response'}}));
 await waitFor(()=>expect(getRun).toHaveBeenCalled());expect(capture.props?.model.assistantActivity).toBe('replying');
 await act(async()=>capture.onEvent!({eventId:'3',eventType:'agent_run_progress',entityVersion:'4',payload:{runId:'r',status:'failed_terminal'}}));
 expect(capture.props?.model.assistantActivity).toBeUndefined();
});

test('confirmation submissions share a key and pending request, retry after failure, and isolate logout',async()=>{
 let finish!:(value:unknown)=>void;const pending=new Promise(resolve=>{finish=resolve;});
 const resolveConfirmation=vi.fn().mockRejectedValueOnce(new Error('lost response')).mockImplementationOnce(()=>pending).mockResolvedValue({});
 const client={setCsrfToken:vi.fn(),getSession:async()=>session('甲','a'),getMessages:async()=>({items:[],hasMore:false}),getCurrentState:async()=>{throw new Error('offline');},getUiPreferences:async()=>preferences('a',1),isReachable:async()=>true,resolveConfirmation,logout:async()=>undefined,login:async()=>session('乙','b')} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);await waitFor(()=>expect(capture.props?.model.session.kind).toBe('active'));
 await act(async()=>{await capture.props!.actions.onConfirm!('c','approve');});
 let retry:unknown;
 act(()=>{retry=capture.props!.actions.onConfirm!('c','approve');void capture.props!.actions.onConfirm!('c','approve');void capture.props!.actions.onConfirm!('c','reject');});
 await waitFor(()=>expect(resolveConfirmation).toHaveBeenCalledTimes(2));
 expect(resolveConfirmation.mock.calls[0]![1]).toBe(resolveConfirmation.mock.calls[1]![1]);
 await act(async()=>{await capture.props!.actions.onLogout!();await capture.props!.actions.onLogin!('b');finish({});await retry;});
 expect(capture.props?.model.actionError).toBeUndefined();
 await act(async()=>{await capture.props!.actions.onConfirm!('c','approve');});
 expect(resolveConfirmation).toHaveBeenCalledTimes(3);
 expect(resolveConfirmation.mock.calls[2]![1]).not.toBe(resolveConfirmation.mock.calls[0]![1]);
});

test('modify retries use the same key only for unchanged fields',async()=>{
 const modifyConfirmation=vi.fn().mockRejectedValue(new Error('network'));
 const client={setCsrfToken:vi.fn(),getSession:async()=>session('甲','a'),getMessages:async()=>({items:[],hasMore:false}),getCurrentState:async()=>{throw new Error('offline');},getUiPreferences:async()=>preferences('a',1),isReachable:async()=>true,modifyConfirmation} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);await waitFor(()=>expect(capture.props?.model.session.kind).toBe('active'));
 for(const value of ['70','70','71'])await act(async()=>{await capture.props!.actions.onModifyConfirmation!('c',{value});});
 expect(modifyConfirmation).toHaveBeenCalledTimes(3);
 expect(modifyConfirmation.mock.calls[0]![1]).toBe(modifyConfirmation.mock.calls[1]![1]);
 expect(modifyConfirmation.mock.calls[2]![1]).not.toBe(modifyConfirmation.mock.calls[1]![1]);
});


test('terminal progress waits for its reply in the message page without a blank activity frame',async()=>{
 let finishPage!:(value:unknown)=>void;
 let pending=false;
 const client={setCsrfToken:vi.fn(),getSession:async()=>session('甲','a'),getMessages:()=>pending?new Promise(resolve=>{finishPage=resolve;}):Promise.resolve({items:[],hasMore:false}),getUiPreferences:async()=>preferences('a',1),isReachable:async()=>true,getCurrentState:async()=>({conversation:{id:'c',processingVersion:'1',eventWatermark:'0',latestSequenceNo:'0'},activeRuns:pending?[]:[{id:'r',processingVersion:'1',entityVersion:'1',status:'queued'}],attachments:[],confirmations:[]})} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);await waitFor(()=>expect(capture.props?.model.assistantActivity).toBe('replying'));
 await waitFor(()=>expect(capture.onEvent).toBeTypeOf('function'));
 pending=true;
 act(()=>capture.onEvent!({eventId:'1',eventType:'agent_run_progress',entityVersion:'2',payload:{runId:'r',status:'completed'}}));
 expect(capture.props?.model.assistantActivity).toBe('replying');
 await act(async()=>{finishPage({items:[{id:'reply',runId:'r',role:'assistant',createdAt:'2026-10-27T03:00:00Z',content:{kind:'text',text:'完成回复'},attachments:[],assistantState:'complete'}],hasMore:false});});
 expect(capture.props?.model.messages[0]?.text).toBe('完成回复');
 expect(capture.props?.model.assistantActivity).toBeUndefined();
});

test('posting and an empty same-version snapshot hand off to the acknowledged run without losing activity',async()=>{
 let acknowledge!:(value:unknown)=>void;const pending=new Promise(resolve=>{acknowledge=resolve;});
 let version='1';
 const client={setCsrfToken:vi.fn(),getSession:async()=>session('甲','a'),getMessages:async()=>({items:[],hasMore:false}),getUiPreferences:async()=>preferences('a',1),isReachable:async()=>true,submitMessage:()=>pending,getCurrentState:async()=>({conversation:{id:'c',processingVersion:version,eventWatermark:'0',latestSequenceNo:'0'},activeRuns:[],attachments:[],confirmations:[]})} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);await waitFor(()=>expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/a.webp'));
 let sending:unknown;
 act(()=>{sending=capture.props!.actions.onSend!('虚构消息');});
 expect(capture.props?.model.assistantActivity).toBe('replying');
 version='2';
 await act(async()=>capture.onEvent!({eventId:'1',eventType:'message_saved',entityVersion:'1',payload:{messageId:'sent'}}));
 expect(capture.props?.model.assistantActivity).toBe('replying');
 await act(async()=>{acknowledge({message:{id:'sent',originalText:'虚构消息'},run:{id:'r',status:'queued',processingVersion:'2'}});await sending;});
 expect(capture.props?.model.assistantActivity).toBe('replying');
});

test('a rejected message submission clears its pending activity without a phantom task',async()=>{
 const client={setCsrfToken:vi.fn(),getSession:async()=>session('甲','a'),getMessages:async()=>({items:[],hasMore:false}),getUiPreferences:async()=>preferences('a',1),isReachable:async()=>true,submitMessage:async()=>{throw new Error('network');},getCurrentState:async()=>({conversation:{id:'c',processingVersion:'1',eventWatermark:'0',latestSequenceNo:'0'},activeRuns:[],attachments:[],confirmations:[]})} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);await waitFor(()=>expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/a.webp'));
 await act(async()=>{expect(capture.props!.actions.onSend!('虚构失败')).toBe(true);});
 expect(capture.props?.model.assistantActivity).toBeUndefined();
 expect(capture.props?.model.messages.at(-1)?.delivery).toBe('send_failed');
});
