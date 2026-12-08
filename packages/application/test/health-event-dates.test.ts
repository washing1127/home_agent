import type {ActionProposal} from '../../contracts/src/actions';
import {expect,test} from 'vitest';
import {createHealthEventService,normalizeEventTime} from '../src';
import {ACTOR,fixture,IDS,NOW,newId} from './support/fake-unit-of-work';
import {command,eventPayload} from './support/commands';

const day=(originalExpression:string)=>({originalExpression,precision:'day' as const,timezone:'Asia/Shanghai'});
test.each([
 ['今天','2026-09-15T16:00:00.000Z'], ['今早','2026-09-15T16:00:00.000Z'],
 ['昨晚','2026-09-14T16:00:00.000Z'], ['前天','2026-09-13T16:00:00.000Z'],
 ['早上','2026-09-15T16:00:00.000Z'], ['2026-09-10','2026-09-09T16:00:00.000Z'],
])('normalizes %s without inventing clock precision',(expression,start)=>{
 expect(normalizeEventTime(day(expression),{messageCreatedAt:NOW.toISOString(),timezone:'Asia/Shanghai'})).toEqual({...day(expression),start});
});
test('unknown dates remain unresolved and explicit timestamps are retained',()=>{
 const anchor={messageCreatedAt:NOW.toISOString(),timezone:'Asia/Shanghai'};
 for(const expression of ['前几天','2026-02-30','不记得'])expect(normalizeEventTime(day(expression),anchor)).toEqual(day(expression));
 expect(normalizeEventTime(day('今天'),{...anchor,messageCreatedAt:null})).toEqual(day('今天'));
 expect(normalizeEventTime(day('早上'),{...anchor,messageText:'昨天早上吃饭'})).toEqual(day('早上'));
 const existing={...day('今早'),start:'2026-09-16T01:00:00Z'};
 expect(normalizeEventTime(existing,anchor)).toEqual(existing);
 const unknown={...day('今天'),precision:'unknown' as const};
 expect(normalizeEventTime(unknown,anchor)).toEqual(unknown);
});
test('absolute dates need no source anchor and respect local daylight saving offset',()=>{
 const value={...day('2026年7月1日'),timezone:'America/New_York'};
 expect(normalizeEventTime(value,{messageCreatedAt:null,timezone:'UTC'})).toEqual({...value,start:'2026-07-01T04:00:00.000Z'});
});
test('relative day uses source message date after a delayed retry, retaining precision and member isolation',async()=>{
 const db=fixture();let processingTime=new Date('2026-09-20T02:00:00Z');
 const service=createHealthEventService({unitOfWork:db.run,newId,now:()=>processingTime,directRecording:true});
 const input=command({action:'health_event.record',payload:{...eventPayload,occurredAt:day('今早')}});
 db.failOnCreate('health_event_sources');expect((await service.execute(ACTOR,input)).status).toBe('failed_retryable');expect(db.rows('health_events')).toHaveLength(0);
 processingTime=new Date('2026-09-21T02:00:00Z');const first=await service.execute(ACTOR,input);expect(first.status).toBe('succeeded');expect(await service.execute(ACTOR,input)).toEqual(first);
 expect(db.rows('health_events')).toEqual([expect.objectContaining({occurredStartAt:new Date('2026-09-15T16:00:00Z'),timePrecision:'day',originalTimeExpression:'今早'})]);
 expect(db.rows('health_event_members').map(r=>r.memberId)).toEqual([IDS.child]);
});
test('composite members retain independently expressed dates',async()=>{
 const db=fixture(),service=createHealthEventService({unitOfWork:db.run,newId,now:()=>NOW,directRecording:true});
 expect((await service.execute(ACTOR,command({action:'health_event.composite_record',payload:{commonEvent:{relatedMemberRefs:[IDS.actor,IDS.child],eventKind:eventPayload.eventKind,statementKind:eventPayload.statementKind,detailsSchemaVersion:1,details:eventPayload.details,occurredAt:day('昨晚')},memberDetails:[{memberRef:IDS.child,detailSchemaVersion:1,details:{text:'虚构儿童今天状态'},occurredAt:day('今早')}]}}))).status).toBe('succeeded');
 expect(db.rows('health_events')[0]?.occurredStartAt).toEqual(new Date('2026-09-14T16:00:00Z'));
 expect(db.rows('health_event_member_details')[0]?.occurredStartAt).toEqual(new Date('2026-09-15T16:00:00Z'));
});
test('changing content preserves date while an explicit date correction uses its own source message',async()=>{
 const db=fixture(),service=createHealthEventService({unitOfWork:db.run,newId,now:()=>NOW,directRecording:true});
 const first=await service.execute(ACTOR,command({action:'health_event.record',payload:{...eventPayload,occurredAt:day('今早')}}));
 const messageId=newId(),sourceId=newId();db.seed('messages',{id:messageId,householdId:IDS.household,conversationId:IDS.conversation,operatorMemberId:IDS.actor,role:'user',sequenceNo:'2',contentType:'text',originalText:'虚构更正：改成昨天',createdAt:new Date('2026-09-18T02:00:00Z')});db.seed('source_items',{id:sourceId,householdId:IDS.household,sourceKind:'message',messageId});
 const correct=(key:string,version:number,replace:Extract<ActionProposal,{action:'health_event.correct'}>['payload']['replace'])=>{const c=command({action:'health_event.correct',payload:{target:{targetRef:first.result!.objectRef!,expectedVersion:version},correctionReason:'虚构更正',replace}},key);return {...c,sourceMessageId:messageId,proposal:{...c.proposal,sourceRefs:[sourceId]}};};
 expect((await service.execute(ACTOR,correct('details',1,{details:{text:'更正内容'}}))).status).toBe('succeeded');
 expect(db.rows('health_events')[0]?.occurredStartAt).toEqual(new Date('2026-09-15T16:00:00Z'));
 expect((await service.execute(ACTOR,correct('date',2,{occurredAt:day('昨天')}))).status).toBe('succeeded');
 expect(db.rows('health_events')[0]?.occurredStartAt).toEqual(new Date('2026-09-16T16:00:00Z'));
});

test.each([
 ['2026-12-07','Asia/Shanghai','2026-12-06T16:00:00.000Z'],
 ['2026-03-08','America/New_York','2026-03-08T05:00:00.000Z'],
 ['2026-03-09','America/New_York','2026-03-09T04:00:00.000Z'],
 ['2026-11-01','America/New_York','2026-11-01T04:00:00.000Z'],
 ['2026-11-02','America/New_York','2026-11-02T05:00:00.000Z'],
])('localDate %s in %s determines the day index without model UTC arithmetic',(localDate,timezone,start)=>{
 const value={...day('晚上'),localDate,timezone,start:'2026-12-07T00:00:00Z',end:'2026-12-08T00:00:00Z'};
 expect(normalizeEventTime(value,{messageCreatedAt:null,timezone:'UTC'})).toEqual({originalExpression:'晚上',precision:'day',timezone,start});
});

test('localDate rejects invalid calendar dates, missing timezone and non-day precision',()=>{
 const anchor={messageCreatedAt:NOW.toISOString(),timezone:'Asia/Shanghai'};
 for(const value of [
  {...day('晚上'),localDate:'2026-02-30'}, {...day('晚上'),localDate:'2026-13-01'},
  {...day('晚上'),localDate:'2026-2-1'}, {...day('晚上'),localDate:'2026-12-07',timezone:'not/a-zone'},
  {originalExpression:'晚上',precision:'day' as const,localDate:'2026-12-07'},
  {...day('晚上'),precision:'instant' as const,localDate:'2026-12-07'},
 ])expect(()=>normalizeEventTime(value,anchor)).toThrow();
});

test('localDate record survives failed write and retry without changing day or member',async()=>{
 const db=fixture(),service=createHealthEventService({unitOfWork:db.run,newId,now:()=>NOW,directRecording:true});
 const occurredAt={...day('晚上'),localDate:'2026-12-07',start:'2026-12-07T00:00:00Z',end:'2026-12-08T00:00:00Z'};
 const input=command({action:'health_event.record',payload:{...eventPayload,occurredAt}});
 db.failOnCreate('health_event_sources');expect((await service.execute(ACTOR,input)).status).toBe('failed_retryable');
 expect(db.rows('health_events')).toHaveLength(0);
 const first=await service.execute(ACTOR,input);expect(first.status).toBe('succeeded');expect(await service.execute(ACTOR,input)).toEqual(first);
 expect(db.rows('health_events')).toEqual([expect.objectContaining({occurredStartAt:new Date('2026-12-06T16:00:00Z'),occurredEndAt:null,timePrecision:'day',originalTimeExpression:'晚上'})]);
 expect(db.rows('health_event_members').map(row=>row.memberId)).toEqual([IDS.child]);
 expect((await service.execute(ACTOR,command({action:'health_event.record',payload:{...eventPayload,occurredAt,relatedMemberRefs:[IDS.foreignMember]}},'foreign-local-day'))).status).toBe('rejected');
 expect(db.rows('health_events')).toHaveLength(1);
 const corrected=command({action:'health_event.correct',payload:{target:{targetRef:first.result!.objectRef!,expectedVersion:1},correctionReason:'虚构日期更正',replace:{occurredAt:{...occurredAt,localDate:'2026-12-06'}}}},'correct-local-day');
 const correction=await service.execute(ACTOR,corrected);expect(correction.status).toBe('succeeded');expect(await service.execute(ACTOR,corrected)).toEqual(correction);
 expect(db.rows('health_events')[0]).toMatchObject({occurredStartAt:new Date('2026-12-05T16:00:00Z'),occurredEndAt:null,originalTimeExpression:'晚上'});
});

test('composite localDate remains independent for each member detail',async()=>{
 const db=fixture(),service=createHealthEventService({unitOfWork:db.run,newId,now:()=>NOW,directRecording:true});
 const input=command({action:'health_event.composite_record',payload:{commonEvent:{relatedMemberRefs:[IDS.actor,IDS.child],eventKind:eventPayload.eventKind,statementKind:eventPayload.statementKind,detailsSchemaVersion:1,details:eventPayload.details,occurredAt:{...day('晚上'),localDate:'2026-12-06'}},memberDetails:[{memberRef:IDS.child,detailSchemaVersion:1,details:{text:'虚构儿童次日情况'},occurredAt:{...day('早上'),localDate:'2026-12-07'}}]}});
 expect((await service.execute(ACTOR,input)).status).toBe('succeeded');
 expect(db.rows('health_events')[0]?.occurredStartAt).toEqual(new Date('2026-12-05T16:00:00Z'));
 expect(db.rows('health_event_member_details')[0]).toMatchObject({memberId:IDS.child,occurredStartAt:new Date('2026-12-06T16:00:00Z')});
});
