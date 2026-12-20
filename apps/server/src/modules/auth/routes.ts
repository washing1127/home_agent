import { randomUUID } from 'node:crypto';
import { ApiSuccessSchema, LoginRequestSchema, SessionViewSchema, SafeError } from '@home-health/contracts';
import type { FastifyInstance } from 'fastify';
import type { PasswordAuthService } from './password-service';
import type { InvitationService } from './invitation-service';
import { createSessionHook,getTrustedHttpContext,csrfFor } from './session-hook';
import { requireOrigin } from './csrf-hook';
import { createRateLimiter } from '../../bootstrap/rate-limit';
import { sessionCookie } from './session-cookie';

const success=(data:unknown)=>({ok:true,data,requestId:randomUUID(),serverTime:new Date().toISOString()});
const expiredCookie='hh_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
export type AuthRouteOptions={familyAdmin?:boolean;service:PasswordAuthService|InvitationService;allowedOrigins:readonly string[];sessionTtlSeconds:number;loginRateLimitPerMinute?:number;previewRateLimitPerMinute?:number;redeemRateLimitPerMinute?:number};
export { sessionCookie } from './session-cookie';

export function registerAuthRoutes(app:FastifyInstance,options:AuthRouteOptions){
 const features = (role: string) => options.familyAdmin && role === 'admin' ? ['chat','family_admin'] : ['chat'];
 const rate=createRateLimiter(options.loginRateLimitPerMinute??10,60_000),session=createSessionHook(options.service);const origin=(req:Parameters<typeof requireOrigin>[0])=>requireOrigin(req,options.allowedOrigins);
 app.post<{Body:{schemaVersion:1;username:string;password?:string;deviceLabel?:string}}>('/api/v1/auth/login',{schema:{body:LoginRequestSchema,response:{200:ApiSuccessSchema(SessionViewSchema)}}},async(req,reply)=>{rate(req.ip);origin(req);if(!('login'in options.service))throw new SafeError({code:'AUTH_INVALID_CREDENTIALS',category:'permission',retryable:false,userMessage:'用户名无效或账号不可用。'});if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''))throw new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'请求内容类型无效。'});const r=await options.service.login(req.body.username,req.body.password??'',req.body.deviceLabel||'家庭设备');reply.header('set-cookie',sessionCookie(r.credential,options.sessionTtlSeconds));return success({memberName:r.memberName,deviceName:r.device.displayName,timezone:r.timezone,features:features(r.role),csrfToken:csrfFor(r.credential,r.session.id)});});
 app.post('/api/v1/auth/logout',async(req,reply)=>{origin(req);const credential=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('hh_session='))?.slice(11);if(credential&&'logout'in options.service)await options.service.logout(credential);reply.header('set-cookie',expiredCookie).code(204).send();});
 app.get('/api/v1/session',{preHandler:session,schema:{response:{200:ApiSuccessSchema(SessionViewSchema)}}},async(req)=>{const c=getTrustedHttpContext(req);const credential=c.rotatedCredential;if(credential){const successorId=credential.split('.')[0]!;return success({memberName:c.memberName,deviceName:c.deviceName,timezone:c.timezone,features:features(c.role),csrfToken:csrfFor(credential,successorId)});}return success({memberName:c.memberName,deviceName:c.deviceName,timezone:c.timezone,features:features(c.role),csrfToken:c.csrfToken});});
}
