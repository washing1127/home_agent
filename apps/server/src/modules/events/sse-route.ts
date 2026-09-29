import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { SafeError, SseCursorHeadersSchema, SseQuerySchema, type SseEnvelope } from '@home-health/contracts';
import type { MemberEventStore, MemberEventWakeups } from '@home-health/infrastructure';
import { HTTP_SECURITY_HEADERS } from '../../bootstrap/http-security';
import { requireOrigin } from '../auth/csrf-hook';
import { createSessionHook, getTrustedHttpContext, getTrustedSessionCredential } from '../auth/session-hook';
import type { InvitationService } from '../auth/invitation-service';

const invalid=()=>new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'事件流请求无效。'});
const limited=()=>new SafeError({code:'RATE_LIMITED',category:'conflict',retryable:true,userMessage:'事件流连接过多。'});
const unavailable=()=>new SafeError({code:'TEMPORARILY_UNAVAILABLE',category:'internal',retryable:true,userMessage:'事件流暂时不可用。'});
const accepts=(value:string|undefined)=>value?.split(',').some(part=>{const [media,...parameters]=part.trim().split(';').map(item=>item.trim().toLowerCase());if(media!=='text/event-stream')return false;const q=parameters.find(item=>item.startsWith('q='));if(q===undefined)return true;if(!/^q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(q))return false;const quality=Number(q.slice(2));return quality>0&&quality<=1;})??false;
export const formatSseFrame=(event:SseEnvelope)=>`id: ${event.eventId}\nevent: ${event.eventType}\ndata: ${JSON.stringify(event)}\n\n`;

export function registerSseRoute(app:FastifyInstance,options:{store:MemberEventStore;wakeups:MemberEventWakeups;authService:InvitationService;allowedOrigins:readonly string[];sessionTtlSeconds:number;heartbeatMs?:number;pollMs?:number;revalidateMs?:number;maxConnectionsPerSession?:number}){
 const active=new Set<()=>void>();let shuttingDown=false;
 const devices=new Map<string,number>(),reservations=new WeakMap<FastifyRequest,()=>void>(),session=createSessionHook(options.authService),heartbeatMs=options.heartbeatMs??15_000,pollMs=options.pollMs??2_000,revalidateMs=options.revalidateMs??10_000,max=options.maxConnectionsPerSession??2;
 const reserve=(request:FastifyRequest,reply:{raw:{once(event:'close',listener:()=>void):unknown}})=>{if(shuttingDown)throw unavailable();const key=getTrustedHttpContext(request).deviceId;if((devices.get(key)??0)>=max)throw limited();devices.set(key,(devices.get(key)??0)+1);let released=false;const release=()=>{if(released)return;released=true;const remaining=Math.max(0,(devices.get(key)??1)-1);if(remaining)devices.set(key,remaining);else devices.delete(key);};reservations.set(request,release);reply.raw.once('close',release);};
 app.get<{Querystring:{lastEventId?:string}}>('/api/v1/events',{schema:{querystring:SseQuerySchema,headers:SseCursorHeadersSchema},preHandler:[session,async(request,reply)=>{if(request.headers.origin!==undefined)requireOrigin(request,options.allowedOrigins);if(!accepts(request.headers.accept))throw invalid();const header=request.headers['last-event-id'],query=request.query.lastEventId;if(Array.isArray(header)||header!==undefined&&typeof header!=='string')throw invalid();if(header!==undefined&&query!==undefined&&header!==query)throw invalid();reserve(request,reply);}]},async(request,reply)=>{
  const release=reservations.get(request)??(()=>undefined),trusted=getTrustedHttpContext(request),identity={householdId:trusted.householdId,memberId:trusted.operatorMemberId},credential=getTrustedSessionCredential(request),explicit=request.query.lastEventId??(request.headers['last-event-id'] as string|undefined),connectionId=randomUUID();
  let cursor:string;try{cursor=explicit??await options.store.internalWatermark(identity);}catch{release();throw unavailable();}if(shuttingDown){release();throw unavailable();}let scanCursor=explicit===undefined;
  let closed=false,pumping=false,pending=false,terminating=false;
  reply.hijack();for(const [name,value] of Object.entries(reply.getHeaders()))if(value!==undefined&&value!==null)reply.raw.setHeader(name,value);reply.raw.writeHead(200,{...HTTP_SECURITY_HEADERS,'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store, no-cache, no-transform','x-accel-buffering':'no','connection':'keep-alive'});reply.raw.flushHeaders();
  let unsubscribe:()=>void=()=>undefined;
  const close=()=>{if(closed)return;closed=true;clearInterval(poll);clearInterval(heartbeat);clearInterval(revalidate);unsubscribe();release();active.delete(finish);reply.raw.off('close',close);};
  const write=(value:string)=>{if(!closed&&!reply.raw.destroyed)reply.raw.write(value);};
  const finish=()=>{close();if(!reply.raw.destroyed)reply.raw.end();};
  const control=async(eventType:'resync_required'|'session_revoked',payload:{reason:'cursor_invalid'|'cursor_expired'|'authorization_scope_changed';watermark:string}|{reason:'session_revoked'})=>{if(terminating||closed)return;terminating=true;try{const event=await options.store.append(identity,{eventType,payload,targetConnectionId:connectionId} as Parameters<MemberEventStore['append']>[1]);write(formatSseFrame(event));}catch{/* A control event without a durable id must not be emitted. */}finally{finish();}};
  const pump=async()=>{if(closed||terminating)return;if(pumping){pending=true;return;}pumping=true;try{do{pending=false;if(cursor==='0'&&await options.store.internalWatermark(identity)==='0')continue;const result=await options.store.replay(identity,{...(scanCursor?{afterScanEventId:cursor}:{afterEventId:cursor}),limit:100,connectionId});if(result.kind==='resync_required'){await control('resync_required',{reason:result.reason,watermark:result.watermark});return;}for(const event of result.events)if(event.eventType!=='reminder_changed')write(formatSseFrame(event));cursor=result.nextCursor;scanCursor=true;if(BigInt(result.nextCursor)<BigInt(result.scanWatermark))pending=true;}while(pending&&!closed&&!terminating);}catch{finish();}finally{pumping=false;}};
  unsubscribe=options.wakeups.subscribe(()=>{void pump().catch(()=>finish());});
  const poll=setInterval(()=>{void pump().catch(()=>finish());},pollMs),heartbeat=setInterval(()=>write(': heartbeat\n\n'),heartbeatMs),revalidate=setInterval(()=>{void options.authService.revalidate(credential).then(current=>{if(current.householdId!==trusted.householdId||current.memberId!==trusted.operatorMemberId||current.deviceId!==trusted.deviceId)throw invalid();}).catch(()=>control('session_revoked',{reason:'session_revoked'}));},revalidateMs);
  active.add(finish);reply.raw.on('close',close);if(explicit!==undefined)await pump();
 });
 app.addHook('preClose',async()=>{shuttingDown=true;for(const finish of [...active])finish();devices.clear();});
}
