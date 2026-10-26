import {expect,test} from 'vitest';
import {activityForRunStatus,activityForSnapshot} from './reply-activity';
test.each(['queued','preparing_inputs','assembling_context','calling_model','executing_tools','validating_actions','executing_actions','composing_response'])('%s shows reply activity',status=>expect(activityForRunStatus(status)).toBe('replying'));
test.each(['completed','completed_needs_confirmation','failed_terminal','cancelled','superseded','unknown'])('%s stops reply activity',status=>expect(activityForRunStatus(status)).toBeUndefined());
test('retry is distinct and an older conversation version cannot keep the indicator alive',()=>{
 expect(activityForRunStatus('failed_retryable')).toBe('retrying');
 expect(activityForSnapshot([{processingVersion:'1',status:'calling_model'},{processingVersion:'2',status:'completed'}],'2')).toBeUndefined();
});
