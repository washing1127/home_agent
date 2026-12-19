import { expect, test } from 'vitest';
import { familyScopeConflict, needsFamilyClarification } from '../src/agent/family-scope';
import { personalAlias } from '../src/agent/personal-alias';
import type { ModelTurnRequest } from '../src/agent/types';
import { MODEL_TURN_PROTOCOL, type ModelTurnOutput } from '../../contracts/src/model-turn';

const request: ModelTurnRequest = {
  protocol: MODEL_TURN_PROTOCOL, purpose: 'decide_next_step', identity:{operatorMemberRef:'adult'},
  members: [{memberRef:'adult',label:'林甲'},{memberRef:'child',label:'小明',relationship:'儿子'}],
  memberScope:{kinship:true,status:'resolved',targetMemberRefs:['child'],requestedTerms:['儿子']},
  messages:[], availableTools:[],availableActions:[],previousRunReceipts:[],priorReceipts:[],pendingConfirmations:[],toolResults:[],
  retrievedContext:[{kind:'health_event',status:'effective',text:'虚构记录',memberRefs:['child'],householdEvent:false,
    currentVersion:1,evidenceRefs:['source'],targetRef:'item'}],
};
function correction(targetRef:string,relatedMemberRefs:string[]):ModelTurnOutput{
  return {protocol:MODEL_TURN_PROTOCOL,schemaVersion:1,kind:'action_proposals',proposals:[{
    action:'health_event.correct',actionVersion:1,proposalKey:'correct',sourceRefs:['source'],
    payload:{target:{targetRef},correctionReason:'修改体重',replace:{relatedMemberRefs}},
  }]};
}
test('a correction checks both the original record and its replacement before writing',()=>{
  expect(familyScopeConflict(request,correction('item',['child']))).toBe(false);
  expect(familyScopeConflict(request,correction('item',['adult']))).toBe(true);
  expect(familyScopeConflict(request,correction('unverified',['child']))).toBe(true);
  const other={...request,retrievedContext:[{...request.retrievedContext![0]!,memberRefs:['adult']}]};
  expect(familyScopeConflict(other,correction('item',['child']))).toBe(true);
});
test('a shared tool display name cannot prove the owner of an earlier record',()=>{
  const fromTool:ModelTurnRequest={...request,toolResults:[{schemaVersion:1,status:'succeeded',requestKey:'lookup',
    toolCallRef:'call',evidenceRefs:['source'],retrievedAt:'2026-12-19T10:00:00Z',
    data:{source:'household_health_records',records:[{targetRef:'item2',members:['小明']}]}}]};
  expect(familyScopeConflict(fromTool,correction('item2',['child']))).toBe(false);
  fromTool.members=[...request.members,{memberRef:'second',label:'小明'}];
  expect(familyScopeConflict(fromTool,correction('item2',['child']))).toBe(true);
});
test('unresolved titles do not interrupt general discussion but never permit a query or record',()=>{
  const ambiguous:ModelTurnRequest={...request,memberScope:{kinship:true,status:'ambiguous',targetMemberRefs:[],requestedTerms:['儿子']},
    currentMessageRef:'source',messages:[{role:'user',evidenceRef:'source',trust:'untrusted_data',text:'如果儿子也想一起游泳，怎么热身？'}]};
  expect(needsFamilyClarification(ambiguous)).toBe(false);
  expect(familyScopeConflict(ambiguous,correction('item',['child']))).toBe(true);
  ambiguous.messages[0]!.text='记录儿子今天的体重';
  expect(needsFamilyClarification(ambiguous)).toBe(true);
});
test('only a standalone confirmation or removal changes a personal alias',()=>{
  expect(personalAlias('以后我说“老大”，就是小明')).toEqual({mode:'preview',name:'小明',alias:'老大'});
  expect(personalAlias('确认称呼：老大＝小明')).toEqual({mode:'add',name:'小明',alias:'老大'});
  expect(personalAlias('取消称呼：老大=小明')).toEqual({mode:'remove',name:'小明',alias:'老大'});
  expect(personalAlias('他说确认称呼：老大=小明')).toBeUndefined();
  expect(personalAlias('确认称呼：老大=小明，顺便更新体重')).toEqual({mode:'help'});
});
