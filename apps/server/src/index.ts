import Fastify from 'fastify';
import type { AuthStore } from '@home-health/infrastructure';
import { installHttpSecurity } from './bootstrap/http-security';
import { createInvitationService } from './modules/auth/invitation-service';
import { registerAuthRoutes } from './modules/auth/routes';
import type { AttachmentStore, ObjectStorage, ReliableMessageStore } from '@home-health/application';
import { registerAttachmentRoutes } from './modules/attachments/routes';
import { registerMessageRoutes } from './modules/messages/routes';

export { loadApplicationConfig, parseApplicationConfig } from './bootstrap/config';
export {
  FileEnvironmentSecretResolver,
  SecretValue,
  type FileEnvironmentSecretResolverOptions,
  type SecretName,
  type SecretResolver,
  type SecretSource,
} from './bootstrap/secrets';

export type ServerAuthOptions={authStore:AuthStore;rotationSecret:string;allowedOrigins:readonly string[];sessionTtlSeconds:number;rotationWindowSeconds:number;rotationOverlapSeconds:number;lastSeenThrottleSeconds?:number;previewRateLimitPerMinute:number;redeemRateLimitPerMinute:number;attachmentStore?:AttachmentStore;objectStorage?:ObjectStorage;messageStore?:ReliableMessageStore;attachmentMaxBytes?:number;attachmentRateLimitPerMinute?:number;messageRateLimitPerMinute?:number};
export function buildServer(options?: ServerAuthOptions) {
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  installHttpSecurity(app);
  app.get('/health', {
    schema: {
      response: {
        200: {
          type: 'object',
          additionalProperties: false,
          required: ['status'],
          properties: { status: { type: 'string', const: 'ok' } },
        },
      },
    },
  }, async () => ({ status: 'ok' as const }));
  if (options) {
    const service=createInvitationService({ store: options.authStore,rotationSecret:options.rotationSecret,sessionTtlMs:options.sessionTtlSeconds*1000,rotationWindowMs:options.rotationWindowSeconds*1000,rotationOverlapMs:options.rotationOverlapSeconds*1000,lastSeenThrottleMs:(options.lastSeenThrottleSeconds??300)*1000 });
    registerAuthRoutes(app, { service, allowedOrigins:options.allowedOrigins,sessionTtlSeconds:options.sessionTtlSeconds,previewRateLimitPerMinute:options.previewRateLimitPerMinute,redeemRateLimitPerMinute:options.redeemRateLimitPerMinute });
    if(options.attachmentStore&&options.objectStorage)registerAttachmentRoutes(app,{store:options.attachmentStore,storage:options.objectStorage,authService:service,allowedOrigins:options.allowedOrigins,rateLimitPerMinute:options.attachmentRateLimitPerMinute??30,...(options.attachmentMaxBytes?{maxBytes:options.attachmentMaxBytes}:{})});
    if(options.messageStore)registerMessageRoutes(app,{store:options.messageStore,authService:service,allowedOrigins:options.allowedOrigins,rateLimitPerMinute:options.messageRateLimitPerMinute??60});
  }
  return app;
}

export { createInvitationService, hashInvitationToken } from './modules/auth/invitation-service';
export { getTrustedHttpContext, type TrustedHttpContext } from './modules/auth/session-hook';
export { createSessionHook } from './modules/auth/session-hook';
export { createCsrfHook } from './modules/auth/csrf-hook';
export { installHttpSecurity } from './bootstrap/http-security';
