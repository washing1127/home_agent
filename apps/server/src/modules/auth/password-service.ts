import { createHash, randomBytes } from 'node:crypto';
import { SafeError } from '@home-health/contracts';
import { newDatabaseId, type AuthStore } from '@home-health/infrastructure';
import { createInvitationService } from './invitation-service';
import { normalizeUsername, verifyPasswordWithDummy } from './password';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const invalid=()=>new SafeError({code:'AUTH_INVALID_CREDENTIALS',category:'permission',retryable:false,userMessage:'用户名无效或账号不可用。'});
export type PasswordAuthOptions={store:AuthStore;rotationSecret:string;usernameOnly?:boolean;environment?:'development'|'test'|'staging'|'production';now?:()=>Date;sessionTtlMs?:number;rotationWindowMs?:number;rotationOverlapMs?:number;lastSeenThrottleMs?:number};

export function createPasswordAuthService(options:PasswordAuthOptions){
  const sessions=createInvitationService(options),now=options.now??(()=>new Date()),ttl=options.sessionTtlMs??90*24*60*60_000;
  return {
    ...sessions,
    async login(username:string,password:string,deviceLabel:string){
      let normalized:string;try{normalized=normalizeUsername(username);}catch{if(!options.usernameOnly)await verifyPasswordWithDummy(password,undefined);throw invalid();}
      const shortDev=normalized==='dev'&&(options.environment==='development'||options.environment==='test');
      if(!options.usernameOnly&&((password.length<8&&!shortDev)||password.length>128)){await verifyPasswordWithDummy(password,undefined);throw invalid();}
      const snapshot=await options.store.credentialSnapshot(normalized);
      const valid=options.usernameOnly===true||await verifyPasswordWithDummy(password,snapshot?.passwordHash);
      const at=now();
      if(!snapshot)throw invalid();
      const available=snapshot.credentialStatus==='active'&&snapshot.memberStatus==='active'&&snapshot.householdStatus==='active'&&(options.usernameOnly===true||!snapshot.lockedUntil||snapshot.lockedUntil<=at);
      if(!valid||!available){if(!valid&&snapshot.memberStatus==='active'&&snapshot.credentialStatus==='active')await options.store.recordLoginFailure(snapshot.memberId,snapshot.authEpoch,at);throw invalid();}
      const secret=randomBytes(32).toString('base64url'),sessionId=newDatabaseId();
      const result=await options.store.completeLogin({memberId:snapshot.memberId,authEpoch:snapshot.authEpoch,deviceId:newDatabaseId(),sessionId,credentialHash:digest(secret),deviceLabel,expiresAt:new Date(at.getTime()+ttl),now:at});
      if(!result)throw invalid();
      return {...result,credential:`${sessionId}.${secret}`};
    },
    async logout(credential:string){const [sessionId,secret,...rest]=credential.split('.');if(sessionId&&secret&&!rest.length&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId))await options.store.revokeSession(sessionId,digest(secret),now());},
  };
}
export type PasswordAuthService=ReturnType<typeof createPasswordAuthService>;
