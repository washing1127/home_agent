import type {AssistantActivity} from '../features/chat/types';
const working = new Set(['queued','preparing_inputs','assembling_context','calling_model','executing_tools','validating_actions','executing_actions','composing_response']);
export function activityForRunStatus(status:string):AssistantActivity|undefined {
  if(status==='failed_retryable')return 'retrying';
  return working.has(status)?'replying':undefined;
}
export function activityForSnapshot(runs:readonly {readonly processingVersion:string;readonly status:string}[],version:string):AssistantActivity|undefined {
  const current=runs.filter(run=>run.processingVersion===version).map(run=>activityForRunStatus(run.status));
  return current.includes('replying')?'replying':current.includes('retrying')?'retrying':undefined;
}
