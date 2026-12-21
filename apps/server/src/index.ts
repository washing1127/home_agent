import { registerScaleRoutes, type ScaleOptions } from './modules/scale/routes';
import { registerFamilyRoutes } from './modules/family/routes';
import type { FamilyHttpStore } from '@home-health/infrastructure';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import type { AuthStore, PushDeliveryStore, ReminderSchedulingStore, TtsStore, AvatarStorage, UiPreferencesHttpStore, MemoryHttpStore } from '@home-health/infrastructure';
import type { QueryStore } from '@home-health/infrastructure';
import { installHttpSecurity } from './bootstrap/http-security';
import { createPasswordAuthService } from './modules/auth/password-service';
import { registerAuthRoutes } from './modules/auth/routes';
import type { AttachmentStore, ObjectStorage, ReliableMessageStore } from '@home-health/application';
import { registerAttachmentRoutes } from './modules/attachments/routes';
import { registerMessageRoutes } from './modules/messages/routes';
import { registerConversationQueryRoutes } from './modules/conversations/routes';
import { registerAgentRunQueryRoutes } from './modules/agent-runs/routes';
import { registerSseRoute } from './modules/events/sse-route';
import type { MemberEventStore, MemberEventWakeups } from '@home-health/infrastructure';
import { registerTtsRoutes } from './modules/tts/routes';
import { registerConfirmationRoutes, type ConfirmationHttpStore } from './modules/confirmations/routes';
import { registerUiPreferencesRoutes } from './modules/ui-preferences/routes';
import { registerMemoryRoutes } from './modules/memories/routes';
import type { UiPreferencesService } from '@home-health/application';

export { loadApplicationConfig, parseApplicationConfig, resolveAvatarConfig } from './bootstrap/config';
export {
  FileEnvironmentSecretResolver,
  SecretValue,
  type FileEnvironmentSecretResolverOptions,
  type SecretName,
  type SecretResolver,
  type SecretSource,
} from './bootstrap/secrets';

export type ServerAuthOptions={scale?:ScaleOptions;familyStore?:FamilyHttpStore;authStore:AuthStore;rotationSecret:string;usernameOnly?:boolean;allowedOrigins:readonly string[];sessionTtlSeconds:number;rotationWindowSeconds:number;rotationOverlapSeconds:number;lastSeenThrottleSeconds?:number;previewRateLimitPerMinute:number;redeemRateLimitPerMinute:number;loginRateLimitPerMinute?:number;environment?:'development'|'test'|'staging'|'production';attachmentStore?:AttachmentStore;objectStorage?:ObjectStorage;messageStore?:ReliableMessageStore;queryStore?:QueryStore;eventStore?:MemberEventStore;eventWakeups?:MemberEventWakeups;reminderStore?:ReminderSchedulingStore;pushStore?:PushDeliveryStore;pushPublicKey?:string;ttsStore?:TtsStore;confirmationStore?:ConfirmationHttpStore;memoryStore?:MemoryHttpStore;uiPreferencesService?:UiPreferencesService;uiPreferencesStore?:UiPreferencesHttpStore;avatarStorage?:AvatarStorage;avatarMaxBytes?:number;avatarRateLimitPerMinute?:number;sseHeartbeatMs?:number;ssePollMs?:number;sseSessionRevalidateMs?:number;sseMaxConnectionsPerSession?:number;attachmentMaxBytes?:number;attachmentRateLimitPerMinute?:number;messageRateLimitPerMinute?:number;ttsRateLimitPerMinute?:number};
export type ServerRuntimeOptions={publicRoot?:string;trustedProxyAddresses?:readonly string[]};
export function buildServer(options?: ServerAuthOptions,runtime:ServerRuntimeOptions={}) {
  const trustedProxies=new Set(runtime.trustedProxyAddresses??[]);
  const app = Fastify({ logger: false,trustProxy:(address)=>trustedProxies.has(address), ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  installHttpSecurity(app);
  if(runtime.publicRoot) {
    app.addHook('onSend',async(request,reply,payload)=>{
      const path=request.url.split('?')[0];
      if (path==='/downloads/android.json' || path==='/downloads/family-assistant.apk') {
        reply.header('cache-control','no-store');
        if (path.endsWith('.apk') && (reply.statusCode===200 || reply.statusCode===206)) {
          reply.type('application/vnd.android.package-archive')
            .header('content-disposition','attachment; filename="family-assistant.apk"');
        }
      }
      return payload;
    });
    void app.register(fastifyStatic,{root:runtime.publicRoot,index:'index.html'});
  }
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
    const service=createPasswordAuthService({ usernameOnly:options.usernameOnly??true,store: options.authStore,rotationSecret:options.rotationSecret,environment:options.environment??'test',sessionTtlMs:options.sessionTtlSeconds*1000,rotationWindowMs:options.rotationWindowSeconds*1000,rotationOverlapMs:options.rotationOverlapSeconds*1000,lastSeenThrottleMs:(options.lastSeenThrottleSeconds??300)*1000 });
    if (options.scale) registerScaleRoutes(app,options.scale,service,options.allowedOrigins);
    const familyAdmin = !!options.familyStore && !!options.avatarStorage && options.usernameOnly !== false;
    if (options.avatarStorage) {
      const maxBytes = options.avatarMaxBytes ?? 5*1024*1024;
      app.addContentTypeParser(/^image\/(?:jpeg|png|webp)$/i, { parseAs: 'buffer', bodyLimit: maxBytes }, (_request, body, done) => done(null, body));
      if (familyAdmin && options.familyStore) registerFamilyRoutes(app, {
        service, store: options.familyStore, allowedOrigins: options.allowedOrigins, storage: options.avatarStorage,
        maxBytes, rateLimitPerMinute: options.avatarRateLimitPerMinute ?? 10,
      });
    }
    registerAuthRoutes(app, { familyAdmin, service, allowedOrigins:options.allowedOrigins,sessionTtlSeconds:options.sessionTtlSeconds,loginRateLimitPerMinute:options.loginRateLimitPerMinute??10 });
    if(options.attachmentStore&&options.objectStorage)registerAttachmentRoutes(app,{store:options.attachmentStore,storage:options.objectStorage,authService:service,allowedOrigins:options.allowedOrigins,rateLimitPerMinute:options.attachmentRateLimitPerMinute??30,...(options.attachmentMaxBytes?{maxBytes:options.attachmentMaxBytes}:{})});
    if(options.messageStore)registerMessageRoutes(app,{store:options.messageStore,authService:service,allowedOrigins:options.allowedOrigins,rateLimitPerMinute:options.messageRateLimitPerMinute??60});
    if(options.queryStore){registerConversationQueryRoutes(app,{store:options.queryStore,authService:service,allowedOrigins:options.allowedOrigins});registerAgentRunQueryRoutes(app,{store:options.queryStore,authService:service});}
    if(options.eventStore&&options.eventWakeups)registerSseRoute(app,{store:options.eventStore,wakeups:options.eventWakeups,authService:service,allowedOrigins:options.allowedOrigins,sessionTtlSeconds:options.sessionTtlSeconds,...(options.sseHeartbeatMs!==undefined?{heartbeatMs:options.sseHeartbeatMs}:{}),...(options.ssePollMs!==undefined?{pollMs:options.ssePollMs}:{}),...(options.sseSessionRevalidateMs!==undefined?{revalidateMs:options.sseSessionRevalidateMs}:{}),...(options.sseMaxConnectionsPerSession!==undefined?{maxConnectionsPerSession:options.sseMaxConnectionsPerSession}:{})});
    if(options.ttsStore)registerTtsRoutes(app,{store:options.ttsStore,authService:service,allowedOrigins:options.allowedOrigins,rateLimitPerMinute:options.ttsRateLimitPerMinute??30,voice:'default',format:'audio/mpeg',voiceConfigVersion:'v1',providerServiceVersion:'unconfigured-v1'});
    if(options.confirmationStore)registerConfirmationRoutes(app,{store:options.confirmationStore,authService:service,allowedOrigins:options.allowedOrigins});
    if(options.uiPreferencesService&&options.uiPreferencesStore&&options.avatarStorage)registerUiPreferencesRoutes(app,{service:options.uiPreferencesService,store:options.uiPreferencesStore,storage:options.avatarStorage,authService:service,allowedOrigins:options.allowedOrigins,maxBytes:options.avatarMaxBytes??5*1024*1024,rateLimitPerMinute:options.avatarRateLimitPerMinute??10});
    if(options.memoryStore)registerMemoryRoutes(app,{store:options.memoryStore,authService:service,allowedOrigins:options.allowedOrigins});
  }
  return app;
}

export { createInvitationService, hashInvitationToken } from './modules/auth/invitation-service';
export { createPasswordAuthService } from './modules/auth/password-service';
export { hashPassword, verifyPassword, normalizeUsername } from './modules/auth/password';
export { getTrustedHttpContext, type TrustedHttpContext } from './modules/auth/session-hook';
export { createSessionHook } from './modules/auth/session-hook';
export { registerSseRoute } from './modules/events/sse-route';
export { createCsrfHook } from './modules/auth/csrf-hook';
export { installHttpSecurity } from './bootstrap/http-security';
