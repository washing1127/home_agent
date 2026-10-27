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
 const sending=new Set<string>(),visible=new Set<string>();
 const value=():AssistantActivity|undefined=>{
  if(sending.size)return 'replying';
  if(!current||visible.has(current.id))return undefined;
  if(current.status==='completed'||current.status==='completed_needs_confirmation')return 'replying';
  return activityForRunStatus(current.status);
 };
 const accept=(next:ActivityRun)=>{
  if(current){
   if(BigInt(next.processingVersion)<BigInt(current.processingVersion))return;
   if(next.processingVersion===current.processingVersion&&next.id===current.id&&BigInt(next.entityVersion??'0')<=BigInt(current.entityVersion??'0'))return;
  }
  current=next;
 };
 return {accept,value,
  beginSend:(key:string)=>{sending.add(key);},endSend:(key:string)=>{sending.delete(key);},
  visibleReplies:(ids:readonly string[])=>{for(const id of ids)visible.add(id);},
  reset:()=>{current=undefined;sending.clear();visible.clear();},pendingRunId:()=>current&&!visible.has(current.id)&&activityForRunStatus(current.status)?current.id:undefined,
  snapshot(runs:readonly ActivityRun[],version:string){
   if(current&&BigInt(version)>BigInt(current.processingVersion))current=undefined;
   for(const run of runs)if(run.processingVersion===version)accept(run);
   return value();
  },
  progress(id:string,status:string,entityVersion:string){if(current?.id===id)accept({...current,status,entityVersion});return value();},
 };
}
