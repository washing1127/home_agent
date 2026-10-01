import { randomUUID } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { API_SCHEMA_VERSION, SafeIdentifierSchema, StrictObject, UUIDSchema, parseOrThrow } from '@home-health/contracts';
import type { FastifyInstance } from 'fastify';
import type { MemoryHttpStore } from '@home-health/infrastructure';
import type { InvitationService } from '../auth/invitation-service';
import { createSessionHook,getTrustedHttpContext } from '../auth/session-hook';
import { createCsrfHook } from '../auth/csrf-hook';
const Params=StrictObject({id:UUIDSchema}),Base=StrictObject({schemaVersion:Type.Literal(API_SCHEMA_VERSION),expectedVersion:Type.Integer({minimum:1}),reason:Type.String({minLength:1,maxLength:512}),clientActionKey:SafeIdentifierSchema}),Patch=StrictObject({...Base.properties,fields:Type.Record(Type.String({minLength:1,maxLength:32}),Type.String({maxLength:512}),{maxProperties:8})});
const ok=(data:unknown)=>({ok:true,data,requestId:randomUUID(),serverTime:new Date().toISOString()});
export function registerMemoryRoutes(app:FastifyInstance,options:{store:MemoryHttpStore;authService:InvitationService;allowedOrigins:readonly string[]}){const session=createSessionHook(options.authService),csrf=createCsrfHook(options.allowedOrigins),identity=(request:Parameters<typeof getTrustedHttpContext>[0])=>{const c=getTrustedHttpContext(request);return{householdId:c.householdId,operatorMemberId:c.operatorMemberId,role:c.role,timezone:c.timezone}as const;};app.get('/api/v1/memories/:id',{preHandler:session},async request=>ok(await options.store.get(identity(request),parseOrThrow(Params,request.params).id)));app.patch('/api/v1/memories/:id',{preHandler:[session,csrf]},async request=>ok(await options.store.correct(identity(request),parseOrThrow(Params,request.params).id,parseOrThrow(Patch,request.body))));app.post('/api/v1/memories/:id/retract',{preHandler:[session,csrf]},async request=>ok(await options.store.retract(identity(request),parseOrThrow(Params,request.params).id,parseOrThrow(Base,request.body))));}
