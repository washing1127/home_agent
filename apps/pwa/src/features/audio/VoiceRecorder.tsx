import { useEffect, useRef, useState } from 'react';

export interface VoiceRecorderProps { readonly maxDurationSeconds:number;readonly onCancel:()=>void;readonly onComplete:(file:File)=>void; }
type RecorderState='idle'|'requesting'|'recording'|'completing'|'failed';
const clock=(seconds:number)=>`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;
const filename=(date=new Date())=>`录音-${date.getFullYear()}${String(date.getMonth()+1).padStart(2,'0')}${String(date.getDate()).padStart(2,'0')}-${String(date.getHours()).padStart(2,'0')}${String(date.getMinutes()).padStart(2,'0')}${String(date.getSeconds()).padStart(2,'0')}`;

export function VoiceRecorder({maxDurationSeconds,onCancel,onComplete}:VoiceRecorderProps){
 const [state,setState]=useState<RecorderState>('idle'),[elapsed,setElapsed]=useState(0),[error,setError]=useState<string>();
 const stream=useRef<MediaStream|undefined>(undefined),recorder=useRef<MediaRecorder|undefined>(undefined),chunks=useRef<Blob[]>([]),cancelled=useRef(false),released=useRef(false);
 const release=()=>{if(released.current)return;released.current=true;stream.current?.getTracks().forEach(track=>track.stop());stream.current=undefined;};
 useEffect(()=>{let disposed=false;setState('requesting');void (async()=>{if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){setState('failed');setError('当前浏览器无法录音，请从右上角菜单的「录音」选择已有音频。');return;}try{const active=await navigator.mediaDevices.getUserMedia({audio:true});if(disposed){active.getTracks().forEach(track=>track.stop());return;}stream.current=active;released.current=false;const r=new MediaRecorder(active);recorder.current=r;chunks.current=[];r.ondataavailable=event=>{if(event.data.size)chunks.current.push(event.data);};r.onstop=()=>{const type=r.mimeType||chunks.current[0]?.type||'audio/webm',blob=new Blob(chunks.current,{type});release();setState('idle');if(!cancelled.current&&blob.size){const ext=type.includes('mp4')?'m4a':'webm';onComplete(new File([blob],`${filename()}.${ext}`,{type}));}};r.start();setState('recording');}catch{release();setState('failed');setError('无法使用麦克风，请检查浏览器权限。');}})();return()=>{disposed=true;cancelled.current=true;if(recorder.current?.state==='recording')recorder.current.stop();release();};},[]);
 useEffect(()=>{if(state!=='recording')return;const timer=window.setInterval(()=>setElapsed(value=>{const next=value+1;if(next>=maxDurationSeconds&&recorder.current?.state==='recording'){setState('completing');recorder.current.stop();}return next;}),1000);return()=>window.clearInterval(timer);},[state,maxDurationSeconds]);
 const cancel=()=>{cancelled.current=true;if(recorder.current?.state==='recording')recorder.current.stop();else release();onCancel();};
 const complete=()=>{if(recorder.current?.state==='recording'){setState('completing');recorder.current.stop();}};
 return <section className="voice-recorder" aria-label="录音">{state==='failed'?<p role="alert">{error}</p>:<p role="timer">{clock(elapsed)}</p>}<div className="inline-actions"><button type="button" onClick={cancel}>取消录音</button><button type="button" disabled={state!=='recording'} onClick={complete}>完成录音</button></div></section>;
}
