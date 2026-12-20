import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { parseOrThrow, SafeError, ScaleCancel, ScalePoll, ScaleReport, ScaleStart, UUIDSchema } from '@home-health/contracts';
import type { ScaleStore } from '@home-health/infrastructure';
import { createRateLimiter } from '../../bootstrap/rate-limit';
import { createCsrfHook, requireJsonContentType } from '../auth/csrf-hook';
import { createSessionHook, getTrustedHttpContext, secureEqual, type SessionAuthService } from '../auth/session-hook';

export type ScaleOptions = {store: ScaleStore; householdId: string; token: string};
const success = (data:unknown) => ({ok:true,data,requestId:randomUUID(),serverTime:new Date().toISOString()});

export function registerScaleRoutes(app:FastifyInstance, config:ScaleOptions,
  service:SessionAuthService, origins:readonly string[]) {
  const {store,token}=config;
  const householdId=parseOrThrow(UUIDSchema,config.householdId);
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid scale credential');
  const session=createSessionHook(service);
  const rate=createRateLimiter(120,60_000);
  const change={preHandler:[session,createCsrfHook(origins)],bodyLimit:512};
  let lastSeen=-Infinity;
  const online=()=>performance.now()-lastSeen<25_000;
  function actor(req:FastifyRequest) {
    const context=getTrustedHttpContext(req);
    if (context.householdId!==householdId) throw new SafeError({
      code:'FORBIDDEN',category:'permission',retryable:false,userMessage:'此家庭未启用称重。'});
    const sessionId=context.rotatedCredential?.split('.')[0]??context.sessionId;
    rate(sessionId);
    return {householdId,operatorMemberId:context.operatorMemberId,sessionId};
  }

  app.get('/api/v1/scale',{preHandler:session},async req=>success(await store.snapshot(actor(req),online())));
  app.post('/api/v1/scale/start',change,async req=>{
    const body=parseOrThrow(ScaleStart,req.body);
    return success(await store.start(actor(req),body.requestId,body.subjectId,online(),body.deadlineMs));
  });
  app.post('/api/v1/scale/cancel',change,async req=>{
    const {requestId}=parseOrThrow(ScaleCancel,req.body);
    return success(await store.cancel(actor(req),requestId));
  });

  const device={bodyLimit:512,onRequest:async (req:FastifyRequest)=>{
    if (!secureEqual(req.headers.authorization??'', 'Bearer '+token)) throw new SafeError({
      code:'AUTH_SESSION_INVALID',category:'permission',retryable:false,userMessage:'设备身份无效。'});
    requireJsonContentType(req);
    rate('gateway');
  }};
  app.post('/api/v1/scale/device/poll',device,async req=>{
    parseOrThrow(ScalePoll,req.body);
    const command=await store.poll(householdId);
    lastSeen=performance.now();
    return command;
  });
  app.post('/api/v1/scale/device/report',device,async (req,reply)=>{
    const report=parseOrThrow(ScaleReport,req.body);
    const accepted=await store.report(householdId,report);
    lastSeen=performance.now();
    if (!accepted) return reply.code(410).send({ok:false});
    return {ok:true};
  });
}
