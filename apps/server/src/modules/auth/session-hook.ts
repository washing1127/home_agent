import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { InvitationService } from './invitation-service';
export type TrustedHttpContext={householdId:string;operatorMemberId:string;deviceId:string;sessionId:string;role:'admin'|'member';timezone:string;memberName:string;deviceName:string;csrfToken:string;rotatedCredential?:string};
const contexts=new WeakMap<FastifyRequest,TrustedHttpContext>();
export const getTrustedHttpContext=(request:FastifyRequest)=>{const value=contexts.get(request);if(!value)throw new Error('Trusted HTTP context unavailable');return value;};
export const csrfFor=(credential:string,sessionId:string)=>createHmac('sha256',credential).update(`csrf:${sessionId}`).digest('base64url');
export const secureEqual=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
export function createSessionHook(service:InvitationService){return async(request:FastifyRequest)=>{
 const cookie=request.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('hh_session='))?.slice(11);
 if(!cookie) throw new (await import('@home-health/contracts')).SafeError({code:'AUTH_SESSION_INVALID',category:'permission',retryable:false,userMessage:'登录已失效，请重新邀请。'});
 const identity=await service.authenticate(cookie); contexts.set(request,{householdId:identity.householdId,operatorMemberId:identity.memberId,deviceId:identity.deviceId,sessionId:identity.session.id,role:identity.role,timezone:identity.timezone,memberName:identity.memberName,deviceName:identity.deviceName,csrfToken:csrfFor(cookie,identity.session.id),...(identity.rotatedCredential?{rotatedCredential:identity.rotatedCredential}:{})});
 };}
