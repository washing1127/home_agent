import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { QueryStore } from '@home-health/infrastructure';
import { AgentRunParamsSchema, AgentRunViewSchema, ApiSuccessSchema, EmptyQuerySchema, parseOrThrow } from '@home-health/contracts';
import type { InvitationService } from '../auth/invitation-service';
import { createSessionHook, getTrustedHttpContext } from '../auth/session-hook';

export function registerAgentRunQueryRoutes(app: FastifyInstance, options: { store: QueryStore; authService: InvitationService }) {
  const session = createSessionHook(options.authService);
  app.get<{ Params: { runId: string } }>('/api/v1/agent-runs/:runId', { preHandler: session, schema: { params: AgentRunParamsSchema, querystring: EmptyQuerySchema, response: { 200: ApiSuccessSchema(AgentRunViewSchema) } } }, async request => {
    const context = getTrustedHttpContext(request);
    const data = await options.store.run({ householdId: context.householdId, memberId: context.operatorMemberId }, request.params.runId);
    return parseOrThrow(ApiSuccessSchema(AgentRunViewSchema), { ok: true, data, requestId: randomUUID(), serverTime: new Date().toISOString() });
  });
}
