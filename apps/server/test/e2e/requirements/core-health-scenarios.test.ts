import { expect, test } from 'vitest';

import { MODEL_TURN_PROTOCOL, parseModelTurnOutput } from '../../../../../packages/contracts/src/model-turn';

const references = { memberRefs:new Set(['member-1']),evidenceRefs:new Set(['message-list','history-1']),receiptRefs:new Set<string>(),confirmationRefs:new Set<string>(),confirmationActionTypes:new Map(),targetRefs:new Set<string>() };
const occurredAt={originalExpression:'今天',start:'2026-09-21T00:00:00.000Z',precision:'day' as const,timezone:'Asia/Shanghai'};

test('场景17：一句话可以形成睡眠、体重和早餐三个独立动作',()=>{
  const output=parseModelTurnOutput({protocol:MODEL_TURN_PROTOCOL,kind:'action_proposals',schemaVersion:1,proposals:[
    {proposalKey:'sleep',action:'health_event.record',actionVersion:1,sourceRefs:['message-list'],payload:{relatedMemberRefs:['member-1'],eventKind:'sleep',occurredAt,eventState:'occurred',statementKind:'self_report',detailsSchemaVersion:1,details:{durationHours:6}}},
    {proposalKey:'weight',action:'health_event.record',actionVersion:1,sourceRefs:['message-list'],payload:{relatedMemberRefs:['member-1'],eventKind:'measurement',occurredAt,eventState:'occurred',statementKind:'self_report',detailsSchemaVersion:1,details:{name:'weight',value:70,unit:'kg'}}},
    {proposalKey:'breakfast',action:'health_event.record',actionVersion:1,sourceRefs:['message-list'],payload:{relatedMemberRefs:['member-1'],eventKind:'diet',occurredAt,eventState:'occurred',statementKind:'self_report',detailsSchemaVersion:1,details:{meal:'breakfast',foods:['oatmeal']}}},
  ]},references);
  expect(output.kind).toBe('action_proposals');if(output.kind==='action_proposals')expect(output.proposals.map(item=>item.action==='health_event.record'&&item.payload.eventKind)).toEqual(['sleep','measurement','diet']);
});

test('场景23：清单结合个人历史的回复必须引用用户清单和历史来源并声明覆盖时间',()=>{
  const output=parseModelTurnOutput({protocol:MODEL_TURN_PROTOCOL,kind:'final_response',schemaVersion:1,message:{text:'结合清单和既往异常记录，建议优先复查虚构指标；其余项目请与医生确认。',evidenceRefs:['message-list','history-1'],receiptRefs:[],dataCoverage:{from:'2025-09-21T00:00:00.000Z',to:'2026-09-21T00:00:00.000Z',lastUpdatedAt:'2026-09-21T01:00:00.000Z'},uncertaintyNotes:['该建议仅用于准备体检讨论，不能替代医生判断。']}},references);
  expect(output.kind).toBe('final_response');if(output.kind==='final_response'){expect(output.message.evidenceRefs).toEqual(['message-list','history-1']);expect(output.message.dataCoverage?.lastUpdatedAt).toBeDefined();expect(output.message.uncertaintyNotes).toHaveLength(1);}
});
