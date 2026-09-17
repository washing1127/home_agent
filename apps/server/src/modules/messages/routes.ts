import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ReliableMessageStore } from '@home-health/application';
import { createReliableMessageIngress } from '@home-health/application';
import type { InvitationService } from '../auth/invitation-service';
import { createSessionHook,getTrustedHttpContext } from '../auth/session-hook';
import { createCsrfHook } from '../auth/csrf-hook';
import { createRateLimiter } from '../../bootstrap/rate-limit';
export function registerMessageRoutes(app:FastifyInstance,options:{store:ReliableMessageStore;authService:InvitationService;allowedOrigins:readonly string[];rateLimitPerMinute:number}){const rate=createRateLimiter(options.rateLimitPerMinute,60_000),session=createSessionHook(options.authService),csrf=createCsrfHook(options.allowedOrigins),ingress=createReliableMessageIngress(options.store);
 app.post('/api/v1/conversations/current/messages',{preHandler:[session,csrf]},async(req,reply)=>{const c=getTrustedHttpContext(req);rate(`${c.sessionId}:${req.ip}`);const result=await ingress.submit({householdId:c.householdId,operatorMemberId:c.operatorMemberId,sessionId:c.sessionId},req.body);reply.code(202);return {ok:true,data:result,requestId:randomUUID(),serverTime:new Date().toISOString()};});
}
