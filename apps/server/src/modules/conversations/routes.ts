import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { QueryStore } from '@home-health/infrastructure';
import { ApiSuccessSchema, CurrentConversationStateSchema, CurrentConversationViewSchema, EmptyQuerySchema, MessageContextRequestSchema, MessageContextSchema, MessageFavoriteSchema, MessageHistoryQuerySchema, MessageSearchRequestSchema, MessagePageSchema, SafeError, parseOrThrow } from '@home-health/contracts';
import { createRateLimiter } from '../../bootstrap/rate-limit';
import { createCsrfHook } from '../auth/csrf-hook';
import type { InvitationService } from '../auth/invitation-service';
import { createSessionHook, getTrustedHttpContext } from '../auth/session-hook';

const success = <T>(schema: Parameters<typeof ApiSuccessSchema>[0], data: T) => parseOrThrow(ApiSuccessSchema(schema), { ok: true, data, requestId: randomUUID(), serverTime: new Date().toISOString() });
const limitOf = (value: unknown) => {
  if (value === undefined) return 50;
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw new SafeError({ code: 'VALIDATION_ERROR', category: 'validation', retryable: false, userMessage: '分页参数无效。' });
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit > 100) throw new SafeError({ code: 'VALIDATION_ERROR', category: 'validation', retryable: false, userMessage: '分页参数无效。' });
  return limit;
};

export function registerConversationQueryRoutes(app: FastifyInstance, options: { store: QueryStore; authService: InvitationService; allowedOrigins: readonly string[] }) {
  const session = createSessionHook(options.authService);
  const identity = (request: Parameters<typeof getTrustedHttpContext>[0]) => { const context = getTrustedHttpContext(request); return { householdId: context.householdId, memberId: context.operatorMemberId }; };
  app.get('/api/v1/conversations/current', { preHandler: session, schema: { querystring: EmptyQuerySchema, response: { 200: ApiSuccessSchema(CurrentConversationViewSchema) } } }, async request => success(CurrentConversationViewSchema, await options.store.current(identity(request))));
  app.get<{ Querystring: { limit?: string; cursor?: string; favorites?: '1' } }>('/api/v1/conversations/current/messages', { preHandler: session, schema: { querystring: MessageHistoryQuerySchema, response: { 200: ApiSuccessSchema(MessagePageSchema) } } }, async request => success(MessagePageSchema, await options.store.messages(identity(request), { includeFavorites: request.query.favorites === '1', limit: limitOf(request.query.limit), ...(request.query.cursor ? { cursor: request.query.cursor } : {}) })));
  const favoriteRate = createRateLimiter(60, 60_000);
  app.post('/api/v1/conversations/current/messages/favorite', {
    preHandler: [session, createCsrfHook(options.allowedOrigins)],
    schema: { querystring: EmptyQuerySchema, response: { 200: ApiSuccessSchema(MessageFavoriteSchema) } },
  }, async request => {
    favoriteRate(getTrustedHttpContext(request).sessionId);
    const input = parseOrThrow(MessageFavoriteSchema, request.body);
    return success(MessageFavoriteSchema, await options.store.setFavorite(identity(request), input));
  });
  const contextRate = createRateLimiter(60, 60_000);
  app.post('/api/v1/conversations/current/messages/context', {
    preHandler: [session, createCsrfHook(options.allowedOrigins)],
    schema: { querystring: EmptyQuerySchema, response: { 200: ApiSuccessSchema(MessageContextSchema) } },
  }, async request => {
    contextRate(getTrustedHttpContext(request).sessionId);
    const input = parseOrThrow(MessageContextRequestSchema, request.body);
    return success(MessageContextSchema, await options.store.messageContext(identity(request), input));
  });
  // Keep private search terms out of URLs and reverse proxy access logs.
  const searchRate = createRateLimiter(60, 60_000);
  app.post('/api/v1/conversations/current/messages/search', {
    preHandler: [session, createCsrfHook(options.allowedOrigins)],
    schema: { querystring: EmptyQuerySchema, response: { 200: ApiSuccessSchema(MessagePageSchema) } },
  }, async request => {
    searchRate(getTrustedHttpContext(request).sessionId);
    const filters = parseOrThrow(MessageSearchRequestSchema, request.body);
    if (filters.from && filters.until && Date.parse(filters.from) >= Date.parse(filters.until)) {
      throw new SafeError({ code: 'VALIDATION_ERROR', category: 'validation', retryable: false, userMessage: '请选择有效日期。' });
    }
    return success(MessagePageSchema, await options.store.messages(identity(request), {
      ...filters, limit: filters.limit ?? 20,
    }));
  });
  app.get('/api/v1/conversations/current/state', { preHandler: session, schema: { querystring: EmptyQuerySchema, response: { 200: ApiSuccessSchema(CurrentConversationStateSchema) } } }, async request => success(CurrentConversationStateSchema, await options.store.state(identity(request))));
}
