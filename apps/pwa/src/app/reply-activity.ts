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

type ActivityRun={id:string;processingVersion:string;status:string;entityVersion?:string};
/** Absence from the active-only list is not a terminal status. */
export function createReplyActivityTracker(){
 let current:ActivityRun|undefined;
 const value=()=>current?activityForRunStatus(current.status):undefined;
 const accept=(next:ActivityRun)=>{
  if(current){
   if(BigInt(next.processingVersion)<BigInt(current.processingVersion))return;
   if(next.processingVersion===current.processingVersion&&next.id===current.id&&BigInt(next.entityVersion??'0')<=BigInt(current.entityVersion??'0'))return;
  }
  current=next;
 };
 return {accept,value,reset:()=>{current=undefined;},pendingRunId:()=>value()?current?.id:undefined,
  snapshot(runs:readonly ActivityRun[],version:string){
   if(current&&BigInt(version)>BigInt(current.processingVersion))current=undefined;
   for(const run of runs)if(run.processingVersion===version)accept(run);
   return value();
  },
  progress(id:string,status:string,entityVersion:string){if(current?.id===id)accept({...current,status,entityVersion});return value();},
 };
}
