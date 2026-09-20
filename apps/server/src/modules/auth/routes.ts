import { randomUUID } from 'node:crypto';
import { ApiSuccessSchema, InvitationPreviewSchema, RedeemInvitationRequestSchema, SessionViewSchema, SafeError } from '@home-health/contracts';
import type { FastifyInstance } from 'fastify';
import type { InvitationService } from './invitation-service';
import { createSessionHook,getTrustedHttpContext,csrfFor } from './session-hook';
import { requireOrigin } from './csrf-hook';
import { createRateLimiter } from '../../bootstrap/rate-limit';
const success=(data:unknown)=>({ok:true,data,requestId:randomUUID(),serverTime:new Date().toISOString()});
export type AuthRouteOptions={service:InvitationService;allowedOrigins:readonly string[];sessionTtlSeconds:number;previewRateLimitPerMinute:number;redeemRateLimitPerMinute:number};
export { sessionCookie } from './session-cookie';
import { sessionCookie } from './session-cookie';
export function registerAuthRoutes(app:FastifyInstance,options:AuthRouteOptions){const previewRate=createRateLimiter(options.previewRateLimitPerMinute,60_000),redeemRate=createRateLimiter(options.redeemRateLimitPerMinute,60_000);const session=createSessionHook(options.service);const origin=(req:Parameters<typeof requireOrigin>[0])=>requireOrigin(req,options.allowedOrigins);
 app.get<{Params:{token:string}}>('/api/v1/invitations/:token/preview',{schema:{response:{200:ApiSuccessSchema(InvitationPreviewSchema)}}},async(req)=>{previewRate(req.ip);origin(req);const p=await options.service.preview(req.params.token);return success(p??{valid:false});});
 app.post<{Params:{token:string};Body:{schemaVersion:1;deviceLabel?:string}}>('/api/v1/invitations/:token/redeem',{schema:{body:RedeemInvitationRequestSchema,response:{200:ApiSuccessSchema(SessionViewSchema)}}},async(req,reply)=>{redeemRate(req.ip);origin(req);if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''))throw new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'请求内容类型无效。'});const r=await options.service.redeem(req.params.token,req.body.deviceLabel||'家庭设备');reply.header('set-cookie',sessionCookie(r.credential,options.sessionTtlSeconds));return success({memberName:r.member.preferredName,deviceName:r.device.displayName,timezone:r.timezone,features:['chat'],csrfToken:csrfFor(r.credential,r.session.id)});});
 app.get('/api/v1/session',{preHandler:session,schema:{response:{200:ApiSuccessSchema(SessionViewSchema)}}},async(req)=>{const c=getTrustedHttpContext(req);const credential=c.rotatedCredential;if(credential){const successorId=credential.split('.')[0]!;return success({memberName:c.memberName,deviceName:c.deviceName,timezone:c.timezone,features:['chat'],csrfToken:csrfFor(credential,successorId)});}return success({memberName:c.memberName,deviceName:c.deviceName,timezone:c.timezone,features:['chat'],csrfToken:c.csrfToken});});
}
