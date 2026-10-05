import { randomUUID } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { API_SCHEMA_VERSION, SafeIdentifierSchema, StrictObject, UUIDSchema, parseOrThrow } from '@home-health/contracts';
import type { FastifyInstance } from 'fastify';
import type { ConfirmationHttpIdentity } from '@home-health/infrastructure';
import type { InvitationService } from '../auth/invitation-service';
import { createCsrfHook } from '../auth/csrf-hook';
import { createSessionHook, getTrustedHttpContext } from '../auth/session-hook';
const Body=Type.Union([
 StrictObject({schemaVersion:Type.Literal(API_SCHEMA_VERSION),clientActionKey:SafeIdentifierSchema,decision:Type.Union([Type.Literal('approve'),Type.Literal('reject')])}),
 StrictObject({schemaVersion:Type.Literal(API_SCHEMA_VERSION),clientActionKey:SafeIdentifierSchema,decision:Type.Literal('modify'),fields:StrictObject({value:Type.Number({minimum:0,maximum:1_000_000}),unit:Type.Union([Type.Literal('kg'),Type.Literal('g')])})}),
]);
const Params=StrictObject({confirmationId:UUIDSchema});
export type ConfirmationHttpStore={resolve(identity:ConfirmationHttpIdentity,id:string,input:{clientActionKey:string;decision:'approve'|'reject'}|{clientActionKey:string;decision:'modify';fields:{value:number;unit:'kg'|'g'}}):Promise<unknown>};
export function registerConfirmationRoutes(app:FastifyInstance,options:{store:ConfirmationHttpStore;authService:InvitationService;allowedOrigins:readonly string[]}){const session=createSessionHook(options.authService),csrf=createCsrfHook(options.allowedOrigins);app.post('/api/v1/confirmations/:confirmationId/resolve',{preHandler:[session,csrf]},async request=>{const params=parseOrThrow(Params,request.params),body=parseOrThrow(Body,request.body),c=getTrustedHttpContext(request);const data=await options.store.resolve({householdId:c.householdId,operatorMemberId:c.operatorMemberId,sessionId:c.sessionId,role:c.role,timezone:c.timezone},params.confirmationId,body);return{ok:true,data,requestId:randomUUID(),serverTime:new Date().toISOString()};});}
