import {expect,test} from 'vitest';
import {activityForRunStatus,activityForSnapshot} from './reply-activity';
test.each(['queued','preparing_inputs','assembling_context','calling_model','executing_tools','validating_actions','executing_actions','composing_response'])('%s shows reply activity',status=>expect(activityForRunStatus(status)).toBe('replying'));
test.each(['completed','completed_needs_confirmation','failed_terminal','cancelled','superseded','unknown'])('%s stops reply activity',status=>expect(activityForRunStatus(status)).toBeUndefined());
test('retry is distinct and an older conversation version cannot keep the indicator alive',()=>{
 expect(activityForRunStatus('failed_retryable')).toBe('retrying');
 expect(activityForSnapshot([{processingVersion:'1',status:'calling_model'},{processingVersion:'2',status:'completed'}],'2')).toBeUndefined();
});

test('missing snapshots preserve activity until a newer explicit terminal status, without stale revival', async()=>{
 const {createReplyActivityTracker}=await import('./reply-activity');
 const tracker=createReplyActivityTracker();
 tracker.accept({id:'r',processingVersion:'2',entityVersion:'1',status:'queued'});
 expect(tracker.snapshot([],'2')).toBe('replying');
 expect(tracker.pendingRunId()).toBe('r');
 tracker.progress('r','completed','3');
 expect(tracker.value()).toBe('replying');
 tracker.visibleReplies(['r']);
 expect(tracker.value()).toBeUndefined();
 tracker.snapshot([{id:'r',processingVersion:'2',entityVersion:'2',status:'calling_model'}],'2');
 expect(tracker.value()).toBeUndefined();
 tracker.accept({id:'new',processingVersion:'3',entityVersion:'1',status:'queued'});
 tracker.progress('r','completed','4');
 expect(tracker.value()).toBe('replying');
 tracker.reset();expect(tracker.value()).toBeUndefined();
});

test('an authoritative run read ends missing activity, and a newer conversation supersedes old activity',async()=>{
 const {createReplyActivityTracker}=await import('./reply-activity');const tracker=createReplyActivityTracker();
 tracker.accept({id:'r',processingVersion:'1',status:'queued'});
 tracker.snapshot([],'1');tracker.accept({id:'r',processingVersion:'1',status:'failed_terminal',entityVersion:'5'});
 expect(tracker.value()).toBeUndefined();expect(tracker.pendingRunId()).toBeUndefined();
 tracker.accept({id:'n',processingVersion:'2',status:'calling_model',entityVersion:'2'});
 expect(tracker.snapshot([],'3')).toBeUndefined();
});

test('send, acknowledgement and final reply visibility form one continuous activity',async()=>{
 const {createReplyActivityTracker}=await import('./reply-activity');const tracker=createReplyActivityTracker();
 tracker.beginSend('s');expect(tracker.value()).toBe('replying');
 tracker.snapshot([],'2');expect(tracker.value()).toBe('replying');
 tracker.accept({id:'r',processingVersion:'2',status:'queued'});tracker.endSend('s');
 expect(tracker.value()).toBe('replying');
 tracker.progress('r','completed','3');expect(tracker.value()).toBe('replying');
 tracker.snapshot([],'2');expect(tracker.value()).toBe('replying');
 tracker.visibleReplies(['r']);expect(tracker.value()).toBeUndefined();
 tracker.accept({id:'r',processingVersion:'2',status:'queued'});expect(tracker.value()).toBeUndefined();
 tracker.beginSend('failed');tracker.endSend('failed');expect(tracker.value()).toBeUndefined();
});
