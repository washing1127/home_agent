import { createDatabase, LocalObjectStorage } from '@home-health/infrastructure';
import { buildServer, FileEnvironmentSecretResolver, loadApplicationConfig } from '../index';
const config=await loadApplicationConfig(process.env.HOME_HEALTH_CONFIG_FILE??'/app/config/application.json');
const resolver=new FileEnvironmentSecretResolver({controlledRoot:process.env.HOME_HEALTH_SECRETS_ROOT??'/run/secrets',sources:{[config.databaseUrlSecretRef]:{kind:'file',relativePath:'database_url'},[config.httpAuth.rotationSecretRef]:{kind:'file',relativePath:'auth_rotation_secret'}}});
const databaseUrl=(await resolver.getRequired(config.databaseUrlSecretRef)).reveal();
const rotationSecret=(await resolver.getRequired(config.httpAuth.rotationSecretRef)).reveal();
const database=createDatabase(databaseUrl,{queryCursorSecret:rotationSecret});
const app = buildServer({authStore:database.auth,rotationSecret,allowedOrigins:config.httpAuth.allowedOrigins,sessionTtlSeconds:config.httpAuth.sessionTtlSeconds,rotationWindowSeconds:config.httpAuth.rotationWindowSeconds,rotationOverlapSeconds:config.httpAuth.rotationOverlapSeconds,lastSeenThrottleSeconds:config.httpAuth.lastSeenThrottleSeconds,previewRateLimitPerMinute:config.httpAuth.previewRateLimitPerMinute,redeemRateLimitPerMinute:config.httpAuth.redeemRateLimitPerMinute,attachmentStore:database.attachmentStore,messageStore:database.messageStore,queryStore:database.queries,eventStore:database.memberEvents,eventWakeups:database.memberEventWakeups,reminderStore:database.reminderScheduling,confirmationStore:database.confirmationHttp,...(process.env.HOME_HEALTH_PROVIDER_MODULE?{pushStore:database.pushDelivery,ttsStore:database.tts}:{}),sseMaxConnectionsPerSession:config.httpAuth.sseMaxConnectionsPerSession??2,sseHeartbeatMs:(config.httpAuth.sseHeartbeatSeconds??15)*1000,ssePollMs:(config.httpAuth.ssePollSeconds??2)*1000,sseSessionRevalidateMs:(config.httpAuth.sseSessionRevalidateSeconds??10)*1000,objectStorage:new LocalObjectStorage(config.attachments?.storageRoot??'/data/attachments',config.attachments?.allowedMediaTypes),attachmentMaxBytes:config.attachments?.maxBytes??25*1024*1024,attachmentRateLimitPerMinute:config.attachments?.uploadRateLimitPerMinute??30,messageRateLimitPerMinute:config.attachments?.messageRateLimitPerMinute??60});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(()=>database.close()).catch(() => { process.exitCode = 1; });
  });
}
try {
  await app.listen({ host: '0.0.0.0', port: 3000 });
} catch {
  console.error('Web failed to start.');
  await database.close();
  process.exitCode = 1;
}
