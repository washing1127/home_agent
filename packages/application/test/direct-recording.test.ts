import {expect,test} from 'vitest';
import {createMemoryService,createHealthEventService} from '../src';
import {ACTOR,fixture,IDS,NOW,newId} from './support/fake-unit-of-work';
import {command,eventPayload} from './support/commands';

test('direct recording preserves source, retry, idempotency and member boundaries for memories',async()=>{
 const db=fixture(),deps={unitOfWork:db.run,newId,now:()=>NOW,directRecording:true};
 const service=createMemoryService(deps);
 const payload={relatedMemberRefs:[IDS.child],memoryKind:'profile' as const,contentSchemaVersion:1 as const,content:{sleepHabit:'早睡',healthGoal:'规律运动'},sensitivity:'ordinary' as const};
 const input=command({action:'memory.propose',payload});
 db.failOnCreate('memory_version_sources');
 expect((await service.execute(ACTOR,input)).status).toBe('failed_retryable');expect(db.rows('memories')).toHaveLength(0);
 const first=await service.execute(ACTOR,input);expect(first.status).toBe('succeeded');
 expect(await service.execute(ACTOR,input)).toEqual(first);
 expect(db.rows('memories')).toHaveLength(1);expect(db.rows('memory_versions')[0]?.confirmationStatus).toBe('effective');
 expect(db.rows('memory_members')).toEqual([expect.objectContaining({memberId:IDS.child})]);expect(db.rows('memory_version_sources')).toHaveLength(1);
 expect(db.rows('confirmation_requests')).toHaveLength(0);
 expect((await service.execute(ACTOR,command({action:'memory.propose',payload:{...payload,relatedMemberRefs:[IDS.foreignMember]}},'foreign'))).status).toBe('rejected');
 expect(db.rows('memories')).toHaveLength(1);
});
test('direct measurement recording does not depend on model field aliases and stays idempotent',async()=>{
 const db=fixture(),service=createHealthEventService({unitOfWork:db.run,newId,now:()=>NOW,directRecording:true});
 const input=command({action:'health_event.record',payload:{...eventPayload,eventKind:'measurement',details:{measurements:[{type:'body_weight',value:64,unit:'kg'}]}}});
 db.failOnCreate('health_event_sources');expect((await service.execute(ACTOR,input)).status).toBe('failed_retryable');
 const first=await service.execute(ACTOR,input);expect(first.status).toBe('succeeded');expect(await service.execute(ACTOR,input)).toEqual(first);
 expect(db.rows('health_events')).toHaveLength(1);expect(db.rows('health_events')[0]?.confirmationStatus).toBe('effective');expect(db.rows('confirmation_requests')).toHaveLength(0);
});
