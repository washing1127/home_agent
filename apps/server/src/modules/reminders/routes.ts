import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { ApiSuccessSchema, CancelReminderResultSchema, EmptyQuerySchema, ReminderActionRequestSchema, ReminderInstanceResultSchema, SnoozeReminderRequestSchema, TodayTodosSchema, UUIDSchema, parseOrThrow } from '@home-health/contracts';
import type { ReminderSchedulingStore } from './types';
import type { InvitationService } from '../auth/invitation-service';
import { createCsrfHook } from '../auth/csrf-hook';
import { createSessionHook, getTrustedHttpContext } from '../auth/session-hook';

const success=<T>(schema:Parameters<typeof ApiSuccessSchema>[0],data:T)=>parseOrThrow(ApiSuccessSchema(schema),{ok:true,data,requestId:randomUUID(),serverTime:new Date().toISOString()});
export function registerReminderRoutes(app:FastifyInstance,options:{store:ReminderSchedulingStore;authService:InvitationService;allowedOrigins:readonly string[];now?:()=>Date}){
 const session=createSessionHook(options.authService),csrf=createCsrfHook(options.allowedOrigins),now=options.now??(()=>new Date());
 const identity=(request:Parameters<typeof getTrustedHttpContext>[0])=>{const c=getTrustedHttpContext(request);return{householdId:c.householdId,memberId:c.operatorMemberId};};
 app.get('/api/v1/todos/today',{preHandler:session,schema:{querystring:EmptyQuerySchema,response:{200:ApiSuccessSchema(TodayTodosSchema)}}},async request=>{const c=getTrustedHttpContext(request);return success(TodayTodosSchema,{timezone:c.timezone,items:await options.store.today(identity(request),now())});});
 app.post<{Params:{id:string};Body:{schemaVersion:1;actionKey:string}}>('/api/v1/reminder-instances/:id/complete',{preHandler:[session,csrf],schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id:UUIDSchema}},body:ReminderActionRequestSchema,response:{200:ApiSuccessSchema(ReminderInstanceResultSchema)}}},async request=>success(ReminderInstanceResultSchema,await options.store.complete(identity(request),request.params.id,request.body.actionKey,now())));
 app.post<{Params:{id:string};Body:{schemaVersion:1;actionKey:string;scheduledAt:string}}>('/api/v1/reminder-instances/:id/snooze',{preHandler:[session,csrf],schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id:UUIDSchema}},body:SnoozeReminderRequestSchema,response:{200:ApiSuccessSchema(ReminderInstanceResultSchema)}}},async request=>success(ReminderInstanceResultSchema,await options.store.snooze(identity(request),request.params.id,request.body.actionKey,new Date(request.body.scheduledAt),now())));
 app.post<{Params:{id:string};Body:{schemaVersion:1;actionKey:string}}>('/api/v1/reminders/:id/cancel',{preHandler:[session,csrf],schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id:UUIDSchema}},body:ReminderActionRequestSchema,response:{200:ApiSuccessSchema(CancelReminderResultSchema)}}},async request=>success(CancelReminderResultSchema,await options.store.cancel(identity(request),request.params.id,request.body.actionKey,now())));
}
