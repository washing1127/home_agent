import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { FamilyAvatarSchema, FamilyRequestSchema, parseOrThrow, SafeError } from '@home-health/contracts';
import { AvatarStorageError, type AvatarStorage, type FamilyHttpStore } from '@home-health/infrastructure';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createRateLimiter } from '../../bootstrap/rate-limit';
import { createCsrfHook } from '../auth/csrf-hook';
import type { SessionAuthService } from '../auth/session-hook';
import { createSessionHook, getTrustedHttpContext } from '../auth/session-hook';
import { hashPassword, normalizeUsername } from '../auth/password';

const success = (data: unknown) => ({ ok: true, data, requestId: randomUUID(), serverTime: new Date().toISOString() });
const invalid = (userMessage: string) => new SafeError({ code: 'VALIDATION_ERROR', category: 'validation', retryable: false, userMessage });

function username(value: string) {
  let normalized: string;
  try { normalized = normalizeUsername(value); }
  catch { throw invalid('用户名需用字母开头，共 3 至 32 位，可使用英文字母、数字、点、下划线和短横线。'); }
  if (normalized === 'dev') throw invalid('该用户名由系统保留，请换一个。');
  return normalized;
}

// The credential table still requires a valid hash. No password is issued or retained.
async function credential(value: string) {
  return { username: username(value), 'password-hash': await hashPassword(randomBytes(48).toString('base64url')) };
}

export function registerFamilyRoutes(app: FastifyInstance, options: {
  service: SessionAuthService; store: FamilyHttpStore; allowedOrigins: readonly string[];
  storage: AvatarStorage; maxBytes: number; rateLimitPerMinute: number;
}) {
  const session = createSessionHook(options.service);
  const admin = async (request: FastifyRequest) => {
    if (getTrustedHttpContext(request).role !== 'admin') throw new SafeError({
      code: 'FORBIDDEN', category: 'permission', retryable: false, userMessage: '只有家庭管理员可以管理成员。',
    });
  };
  const rate = createRateLimiter(options.rateLimitPerMinute, 60_000);
  app.get('/api/v1/family', { preHandler: [session, admin] }, async request =>
    success(await options.store.get(getTrustedHttpContext(request))));
  app.post('/api/v1/family/actions', {
    preHandler: [session, admin, createCsrfHook(options.allowedOrigins)],
  }, async request => {
    const body = parseOrThrow(FamilyRequestSchema, request.body);
    if ('username' in body.action && body.action.username !== undefined) body.action.username = username(body.action.username);
    return success(await options.store.execute(getTrustedHttpContext(request), body, credential));
  });
  app.post<{ Params: { memberId: string } }>('/api/v1/family/members/:memberId/avatar', {
    preHandler: [session, admin, createCsrfHook(options.allowedOrigins, 'image')],
    bodyLimit: options.maxBytes,
  }, async request => {
    const context = getTrustedHttpContext(request);
    const command = parseOrThrow(FamilyAvatarSchema, {
      memberId: request.params.memberId, expectedVersion: request.headers['x-expected-version'],
      clientActionKey: request.headers['x-client-action-key'],
    });
    const bytes = request.body;
    if (request.headers['content-type']?.toLowerCase() !== 'image/webp' || !Buffer.isBuffer(bytes)) throw invalid('请上传 WebP 格式的头像。');
    return success(await options.store.avatar(context, {
      ...command, sha256: createHash('sha256').update(bytes).digest('hex'),
      store: async () => {
        rate(context.operatorMemberId + ':' + request.ip);
        try { return await options.storage.storeNormalized(bytes, { declaredMediaType: 'image/webp', maxBytes: options.maxBytes }); }
        catch (error) {
          if (error instanceof AvatarStorageError) throw invalid('头像图片无效，请换一张。');
          throw error;
        }
      },
    }));
  });
}
