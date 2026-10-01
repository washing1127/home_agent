import { randomUUID } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import {
  API_SCHEMA_VERSION,
  SafeError,
  StrictObject,
  UUIDSchema,
  parseOrThrow,
  type UpdateUiPreferencesRequest,
} from '@home-health/contracts';
import type { UiPreferencesService } from '@home-health/application';
import { AvatarStorageError, type AvatarStorage, type UiPreferencesHttpStore } from '@home-health/infrastructure';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { InvitationService } from '../auth/invitation-service';
import { createCsrfHook } from '../auth/csrf-hook';
import { createSessionHook, getTrustedHttpContext, secureEqual } from '../auth/session-hook';
import { requireOrigin } from '../auth/csrf-hook';
import { createRateLimiter } from '../../bootstrap/rate-limit';

const ManagedParams = StrictObject({ memberId: UUIDSchema });
const AssetParams = StrictObject({ assetId: UUIDSchema });
const success = (data: unknown) => ({ ok: true, data, requestId: randomUUID(), serverTime: new Date().toISOString() });
const actor = (request: FastifyRequest) => {
  const context = getTrustedHttpContext(request);
  return { householdId: context.householdId, operatorMemberId: context.operatorMemberId, role: context.role, timezone: context.timezone } as const;
};
const expectedVersion = (request: FastifyRequest) => {
  const raw = request.headers['x-avatar-expected-version'];
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) throw new SafeError({ code: 'VALIDATION_ERROR', category: 'validation', retryable: false, userMessage: '头像版本无效。' });
  return Number(raw);
};

export function registerUiPreferencesRoutes(app: FastifyInstance, options: {
  service: UiPreferencesService;
  store: UiPreferencesHttpStore;
  storage: AvatarStorage;
  authService: InvitationService;
  allowedOrigins: readonly string[];
  maxBytes: number;
  rateLimitPerMinute: number;
}) {
  const session = createSessionHook(options.authService);
  const csrf = createCsrfHook(options.allowedOrigins);
  const imageCsrf = async (request: FastifyRequest) => {
    requireOrigin(request, options.allowedOrigins);
    const expected = getTrustedHttpContext(request).csrfToken, actual = request.headers['x-csrf-token'];
    if (typeof actual !== 'string' || !secureEqual(actual, expected)) throw new SafeError({ code: 'FORBIDDEN', category: 'permission', retryable: false, userMessage: '安全令牌无效。' });
  };
  const rate = createRateLimiter(options.rateLimitPerMinute, 60_000);
  app.addContentTypeParser(/^image\/(?:jpeg|png|webp)$/i, { parseAs: 'buffer', bodyLimit: options.maxBytes }, (_request, body, done) => done(null, body));

  app.get('/api/v1/ui-preferences', { preHandler: session }, async request => success(await options.service.get(actor(request))));
  app.put('/api/v1/ui-preferences', { preHandler: [session, csrf] }, async request => {
    const body = parseOrThrow(StrictObject({ schemaVersion: Type.Literal(API_SCHEMA_VERSION), fontScale: Type.Union([Type.Literal('system'), Type.Literal('standard'), Type.Literal('large'), Type.Literal('extra_large')]), expectedVersion: Type.Integer({ minimum: 1 }) }), request.body) as UpdateUiPreferencesRequest;
    return success(await options.service.update(actor(request), body));
  });

  const upload = async (request: FastifyRequest, purpose: 'member' | 'assistant', target: 'self' | 'assistant' | { managedMemberId: string }) => {
    const context = getTrustedHttpContext(request);
    if (typeof target === 'object' && context.role !== 'admin') throw new SafeError({ code: 'NOT_FOUND', category: 'permission', retryable: false, userMessage: '未找到该成员。' });
    rate(`${context.operatorMemberId}:${request.ip}`);
    if (!Buffer.isBuffer(request.body)) throw new SafeError({ code: 'VALIDATION_ERROR', category: 'validation', retryable: false, userMessage: '头像图片无效。' });
    const mediaType = request.headers['content-type'];
    let stored;
    try {
      stored = await options.storage.storeNormalized(request.body, { declaredMediaType: typeof mediaType === 'string' ? mediaType.toLowerCase() : '', maxBytes: options.maxBytes });
    } catch (error) {
      if (error instanceof AvatarStorageError) throw new SafeError({ code: error.code, category: 'validation', retryable: false, userMessage: '头像图片无效。', cause: error });
      throw error;
    }
    const asset = await options.store.createAsset({ householdId: context.householdId, operatorMemberId: context.operatorMemberId }, purpose, stored);
    return options.service.replaceAvatar(actor(request), { schemaVersion: API_SCHEMA_VERSION, target, assetId: asset.id, expectedVersion: expectedVersion(request) });
  };
  app.post('/api/v1/avatars/self', { preHandler: [session, imageCsrf] }, async (request, reply) => { const data = await upload(request, 'member', 'self'); reply.code(201); return success(data); });
  app.post('/api/v1/avatars/assistant', { preHandler: [session, imageCsrf] }, async (request, reply) => { const data = await upload(request, 'assistant', 'assistant'); reply.code(201); return success(data); });
  app.post('/api/v1/managed-members/:memberId/avatar', { preHandler: [session, imageCsrf] }, async (request, reply) => {
    const params = parseOrThrow(ManagedParams, request.params);
    const data = await upload(request, 'member', { managedMemberId: params.memberId });
    reply.code(201); return success(data);
  });
  app.get('/api/v1/avatar-assets/:assetId/content', { preHandler: session }, async (request, reply) => {
    const params = parseOrThrow(AssetParams, request.params), context = getTrustedHttpContext(request);
    const asset = await options.store.findAsset(context.householdId, params.assetId);
    if (!asset || asset.status !== 'active') throw new SafeError({ code: 'NOT_FOUND', category: 'validation', retryable: false, userMessage: '头像不存在。' });
    reply.type('image/webp').header('cache-control', 'private, max-age=31536000, immutable');
    return options.storage.read(asset.storageKey);
  });
}
