import { SafeError } from '@home-health/contracts';
import type { FastifyRequest } from 'fastify';
import { getTrustedHttpContext,secureEqual } from './session-hook';
export function requireOrigin(request:FastifyRequest,allowedOrigins:readonly string[]){const origin=request.headers.origin;if(typeof origin!=='string'||!allowedOrigins.includes(origin))throw new SafeError({code:'FORBIDDEN',category:'permission',retryable:false,userMessage:'请求来源无效。'});}
export function createCsrfHook(allowedOrigins:readonly string[]){return async(request:FastifyRequest)=>{requireOrigin(request,allowedOrigins);requireJsonContentType(request);const expected=getTrustedHttpContext(request).csrfToken;const actual=request.headers['x-csrf-token'];if(typeof actual!=='string'||!secureEqual(actual,expected))throw new SafeError({code:'FORBIDDEN',category:'permission',retryable:false,userMessage:'安全令牌无效。'});};}
export function requireJsonContentType(request:FastifyRequest){if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers['content-type']??''))throw new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'请求内容类型无效。'});}
