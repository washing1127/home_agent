import {expect,test} from 'vitest';
import {assembleHarnessTurn} from '../src/agent/prompt-assembler';
import {defaultHarnessProfile} from '../src/agent/harness-profile';
import type {ModelTurnRequest} from '../src/agent/types';
const msg=(role:'user'|'assistant',text:string,n:number)=>({role,text,evidenceRef:`evidence-${n}`,trust:'untrusted_data' as const});
const request=(messages:ModelTurnRequest['messages']):ModelTurnRequest=>({protocol:'home-health-agent/model-turn/v1',purpose:'decide_next_step',messages,members:[{memberRef:'member-1',label:'虚构成员'}],pendingConfirmations:[],availableTools:[],availableActions:[],priorReceipts:[],toolResults:[]});
const history=(messages:ModelTurnRequest['messages'],budget:number)=>{const p=defaultHarnessProfile();p.context.sections.find(x=>x.name==='recentMessages')!.maxTokens=budget;const output=assembleHarnessTurn(p,'decision',request(messages));return JSON.parse(output.messages[1].content).sections.find((x:{name:string})=>x.name==='recentMessages').data;};
test('long assistant reply cannot survive without the preceding user question',()=>{const messages=[msg('user','虚构问题'.repeat(80),1),msg('assistant','回答',2),msg('user','继续',3)];expect(history(messages,200)).toEqual([]);});
test('recent complete group survives while older oversized group is excluded',()=>{const messages=[msg('user','旧问题'.repeat(200),1),msg('assistant','旧答',2),msg('user','新问',3),msg('assistant','新答',4),msg('user','继续',5)];expect(history(messages,400)).toEqual(messages.slice(2,4).map(m=>({...m,previousTurn:true})));});
test('adjacent user messages remain together and input text is unchanged',()=>{const messages=[msg('user','先说'.repeat(200),1),msg('user','补充',2),msg('assistant','答',3),msg('user','当前原文',4)];expect(history(messages,250)).toEqual([]);expect(messages[3]!.text).toBe('当前原文');});
test('window boundary never introduces an orphan assistant answer',()=>{const messages=[msg('assistant','原问题在窗口以外',1),msg('user','新问',2),msg('assistant','新答',3),msg('user','继续',4)];expect(history(messages,1000)).toEqual(messages.slice(1,3).map(m=>({...m,previousTurn:true})));});
test('conversation summary has its own untrusted section and does not replace current words',()=>{
 const profile=defaultHarnessProfile(),value=request([msg('user','当前原话',1)]);
 Object.assign(value,{conversationSummary:{text:'虚构早期话题摘要',incomplete:false},conversationCoverage:{summaryStatus:'generated',incomplete:false}});
 const output=assembleHarnessTurn(profile,'decision',value),body=JSON.parse(output.messages[1].content);
 expect(body.sections.find((s:{name:string})=>s.name==='conversationSummary')).toMatchObject({trust:'untrusted_data',data:[{text:'虚构早期话题摘要',incomplete:false}]});
 expect(body.sections.find((s:{name:string})=>s.name==='currentMessage').data.text).toBe('当前原话');
 expect(output.messages[0].content).toContain('聊天摘要不是正式健康事实');
});
test('newest tool query result is kept when earlier results exhaust the budget',()=>{
 const p=defaultHarnessProfile();p.context.sections.find(s=>s.name==='toolResults')!.maxTokens=600;
 const value=request([msg('user','查一下',1)]);
 const result=(n:number,text:string)=>({schemaVersion:1 as const,requestKey:`q${n}`,toolCallRef:`tool-${n}`,retrievedAt:'2026-12-07T00:00:00.000Z',evidenceRefs:[],status:'succeeded' as const,data:{text}});
 value.toolResults=[result(1,'旧结果'.repeat(400)),result(2,'最近查询结果')];
 const output=assembleHarnessTurn(p,'decision',value),body=JSON.parse(output.messages[1].content);
 expect(body.sections.find((s:{name:string})=>s.name==='toolResults').data).toEqual([value.toolResults[1]]);
});
test('family overview permits read-only tool requests in decision phase only',()=>{
 const value=request([msg('user','家人怎么样',1)]);value.familyUpdates={id:'family-updates',version:1,mode:'overview',activity:[]};
 const p=defaultHarnessProfile(),decision=assembleHarnessTurn(p,'decision',value).messages[0].content;
 expect(decision).not.toContain('只返回kind="final_response"');expect(decision).toContain('tool_requests');
 expect(assembleHarnessTurn(p,'finalResponse',value).messages[0].content).toContain('只返回kind="final_response"');
});

test('number reminders follow visible user evidence only, without inheriting assistant guesses',()=>{
 const r=request([msg('user','深蹲 42.5kg 做了 6 次',1),msg('assistant','刚才的 55kg',2),msg('user','下一次呢？',3)]);
 r.timeContext={localDate:'2028-03-01',timezone:'Asia/Shanghai',messageCreatedAt:'2028-02-29T16:03:00Z'};
 const profile=defaultHarnessProfile();
 const read=()=>JSON.parse(assembleHarnessTurn(profile,'decision',r).messages[1].content);
 const body=read();
 expect(body.turnFacts).toMatchObject({previousDate:'2028-02-29',currentActions:[]});
 const recent=body.sections.find((s:{name:string})=>s.name==='recentMessages').data;
 expect(recent[0].reportedNumbers).toEqual(['42.5kg','6次']);
 expect(recent[1].reportedNumbers).toBeUndefined();
 profile.context.sections.find(s=>s.name==='recentMessages')!.maxTokens=10;
 expect(JSON.stringify(read())).not.toContain('42.5');
});

test('turn facts separate past successful actions from the rejected current attempt',()=>{
 const r=request([msg('user','那我呢？',1)]);
 r.memberScope={status:'resolved',targetMemberRefs:['member-1'],requestedTerms:['自己']};
 r.previousRunReceipts=[{action:'health_event.record',status:'succeeded',receiptRef:'old',proposalKey:'past'}];
 r.priorReceipts=[{action:'health_event.correct',status:'rejected',receiptRef:'new',proposalKey:'current'}];
 const body=JSON.parse(assembleHarnessTurn(defaultHarnessProfile(),'finalResponse',r).messages[1].content);
 expect(body.turnFacts).toEqual({subjectRefs:['member-1'],currentActions:[{action:'health_event.correct',status:'rejected'}]});
});
