import { createDatabase, LocalObjectStorage } from '@home-health/infrastructure';
import { buildServer, FileEnvironmentSecretResolver, loadApplicationConfig } from '../index';
import { createOperationalLogger } from '../bootstrap/logging';
import { operationalMetrics } from '../bootstrap/metrics';
import { isolatedRuntimePolicy } from '../bootstrap/isolated-runtime';
const logger=createOperationalLogger({service:'web',version:process.env.npm_package_version??'0.0.0'});
const config=await loadApplicationConfig(process.env.HOME_HEALTH_CONFIG_FILE??'/app/config/application.json');
const notificationProvider=config.routes.notification?config.providers.find(provider=>provider.instanceName===config.routes.notification?.preferred):undefined,pushPublicKeyRef=notificationProvider?.secretRefs.publicKey;
const resolver=new FileEnvironmentSecretResolver({controlledRoot:process.env.HOME_HEALTH_SECRETS_ROOT??'/run/secrets',sources:{[config.databaseUrlSecretRef]:{kind:'file',relativePath:'database_url'},[config.httpAuth.rotationSecretRef]:{kind:'file',relativePath:'auth_rotation_secret'},...(pushPublicKeyRef?{[pushPublicKeyRef]:{kind:'file' as const,relativePath:'vapid_public_key'}}:{})}});
const databaseUrl=(await resolver.getRequired(config.databaseUrlSecretRef)).reveal();
const rotationSecret=(await resolver.getRequired(config.httpAuth.rotationSecretRef)).reveal();
const pushPublicKey=pushPublicKeyRef?(await resolver.getRequired(pushPublicKeyRef)).reveal():undefined;
const database=createDatabase(databaseUrl,{queryCursorSecret:rotationSecret});
const environment=process.env.NODE_ENV==='development'?'development':process.env.NODE_ENV==='test'?'test':process.env.NODE_ENV==='staging'?'staging':'production';
await database.auth.assertEnvironmentSafe(environment);
const runtime=isolatedRuntimePolicy(process.env);
const app = buildServer({authStore:database.auth,rotationSecret,environment,allowedOrigins:config.httpAuth.allowedOrigins,sessionTtlSeconds:config.httpAuth.sessionTtlSeconds,rotationWindowSeconds:config.httpAuth.rotationWindowSeconds,rotationOverlapSeconds:config.httpAuth.rotationOverlapSeconds,lastSeenThrottleSeconds:config.httpAuth.lastSeenThrottleSeconds,previewRateLimitPerMinute:config.httpAuth.previewRateLimitPerMinute,redeemRateLimitPerMinute:config.httpAuth.redeemRateLimitPerMinute,attachmentStore:database.attachmentStore,messageStore:database.messageStore,queryStore:database.queries,eventStore:database.memberEvents,eventWakeups:database.memberEventWakeups,...(runtime.remindersEnabled?{reminderStore:database.reminderScheduling}:{}),confirmationStore:database.confirmationHttp,...(runtime.providersEnabled&&runtime.webPushEnabled&&pushPublicKey?{pushStore:database.pushDelivery,pushPublicKey,ttsStore:database.tts}:{}),sseMaxConnectionsPerSession:config.httpAuth.sseMaxConnectionsPerSession??2,sseHeartbeatMs:(config.httpAuth.sseHeartbeatSeconds??15)*1000,ssePollMs:(config.httpAuth.ssePollSeconds??2)*1000,sseSessionRevalidateMs:(config.httpAuth.sseSessionRevalidateSeconds??10)*1000,objectStorage:new LocalObjectStorage(config.attachments?.storageRoot??'/data/attachments',config.attachments?.allowedMediaTypes),attachmentMaxBytes:config.attachments?.maxBytes??25*1024*1024,attachmentRateLimitPerMinute:config.attachments?.uploadRateLimitPerMinute??30,messageRateLimitPerMinute:config.attachments?.messageRateLimitPerMinute??60});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(()=>database.close()).catch(() => { process.exitCode = 1; });
  });
}
try {
  await app.listen({ host: '0.0.0.0', port: 3000 });
  operationalMetrics.setWebUp(true);logger.info({status:'started'},'event');
} catch {
  operationalMetrics.setWebUp(false);logger.error({status:'failed',errorCategory:'startup'},'event');
  await database.close();
  process.exitCode = 1;
}
