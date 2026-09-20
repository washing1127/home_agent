import { createHash, createHmac, randomBytes } from 'node:crypto';
import { SafeError } from '@home-health/contracts';
import { newDatabaseId, type AuthStore } from '@home-health/infrastructure';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const invalid=()=>new SafeError({code:'AUTH_SESSION_INVALID',category:'permission',retryable:false,userMessage:'邀请无效或已过期。'});
export type InvitationServiceOptions={store:AuthStore;rotationSecret:string;now?:()=>Date;sessionTtlMs?:number;rotationWindowMs?:number;rotationOverlapMs?:number;lastSeenThrottleMs?:number};
export function createInvitationService(options:InvitationServiceOptions){
 if(options.rotationSecret.length<32)throw new Error('Rotation secret must contain at least 32 characters');
 const now=options.now??(()=>new Date()); const ttl=options.sessionTtlMs??1000*60*60*24*90;const window=options.rotationWindowMs??1000*60*60*24*7;const overlap=options.rotationOverlapMs??300_000;const throttle=options.lastSeenThrottleMs??300_000;const rotationSecret=options.rotationSecret;
 return {
  sessionTtlSeconds: Math.floor(ttl / 1000),
  preview:async(token:string)=>options.store.preview(digest(token),now()),
  async redeem(token:string,deviceLabel:string){
   const secret=randomBytes(32).toString('base64url'), sessionId=newDatabaseId();
   const result=await options.store.redeem({tokenHash:digest(token),credentialHash:digest(secret),deviceLabel,
    expiresAt:new Date(now().getTime()+ttl),deviceId:newDatabaseId(),sessionId,now:now()});
   if(!result) throw invalid();
   return {...result,credential:`${sessionId}.${secret}`};
  },
 async authenticate(credential:string){
   const [sessionId,secret,...rest]=credential.split('.');
   if(!sessionId||!secret||rest.length) throw invalid();
   const at=now();const credentialHash=digest(secret);const result=await options.store.findSession(sessionId,credentialHash,at);
   if(!result) throw invalid();
   await options.store.touchLastSeen(result.session.id,result.deviceId,at,throttle);
   if(result.session.expiresAt.getTime()-at.getTime()<=window){const successorSecret=createHmac('sha256',rotationSecret).update(credential).digest('base64url');const rotated=await options.store.rotateSession({sessionId,credentialHash,successorId:newDatabaseId(),successorCredentialHash:digest(successorSecret),now:at,expiresAt:new Date(at.getTime()+ttl),overlapUntil:new Date(at.getTime()+overlap)});if(rotated)return {...result,rotatedCredential:`${rotated.successorId}.${successorSecret}`};}
   return {...result,rotatedCredential:undefined};
  },
  async revalidate(credential:string){
   const [sessionId,secret,...rest]=credential.split('.');if(!sessionId||!secret||rest.length)throw invalid();
   const result=await options.store.findSession(sessionId,digest(secret),now());if(!result)throw invalid();return result;
  },
 };
}
export type InvitationService=ReturnType<typeof createInvitationService>;
export const hashInvitationToken=digest;
