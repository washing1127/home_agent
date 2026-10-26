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
 const client={setCsrfToken:vi.fn(),getSession:vi.fn(async()=>session('成员甲','a')),getMessages:vi.fn(async()=>({items:completed?[{id:'reply',role:'assistant',content:{kind:'text',text:'回复已经完成'},attachments:[],assistantState:'complete'}]:[],hasMore:false})),getCurrentState:vi.fn(async()=>({conversation:{id:'c',processingVersion:completed?'2':'1',eventWatermark:'0',latestSequenceNo:'0'},activeRuns:[],attachments:[],confirmations:[]})),getUiPreferences:vi.fn(async()=>preferences('a',1)),isReachable:vi.fn(async()=>true),submitMessage:vi.fn(()=>pending)} as unknown as ApiClient;
 render(<AppRuntime client={client}/>);
 await waitFor(()=>expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/a.webp'));
 await waitFor(()=>expect(capture.onEvent).toBeTypeOf('function'));
 let sending:unknown;act(()=>{sending=capture.props!.actions.onSend!('虚构问题');});
 completed=true;
 act(()=>capture.onEvent!({eventId:'1',eventType:'agent_run_progress',entityVersion:'2',payload:{runId:'r',status:'completed'}}));
 await waitFor(()=>expect(capture.props?.model.messages[0]?.text).toBe('回复已经完成'));
 await act(async()=>{finishSend({message:{id:'sent',originalText:'虚构问题'},run:{status:'queued',processingVersion:'2'}});await sending;});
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
  await act(async()=>{await capture.props!.actions.onLogin!('member-b','password');});
  await waitFor(()=>expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/b.webp'));
  await act(async()=>{resolveOldAvatar(preferences('late-a',3));await Promise.resolve();await Promise.resolve();});
  expect(capture.props?.model.uiPreferences?.memberAvatar?.contentUrl).toBe('/b.webp');
});
