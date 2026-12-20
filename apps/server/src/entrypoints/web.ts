import { AvatarStorage, createDatabase, LocalObjectStorage } from '@home-health/infrastructure';
import { buildServer, FileEnvironmentSecretResolver, loadApplicationConfig, resolveAvatarConfig } from '../index';
import { createOperationalLogger } from '../bootstrap/logging';
import { operationalMetrics } from '../bootstrap/metrics';
import { isolatedRuntimePolicy } from '../bootstrap/isolated-runtime';
const logger=createOperationalLogger({service:'web',version:process.env.npm_package_version??'0.0.0'});
const config=await loadApplicationConfig(process.env.HOME_HEALTH_CONFIG_FILE??'/app/config/application.json');
const resolver=new FileEnvironmentSecretResolver({controlledRoot:process.env.HOME_HEALTH_SECRETS_ROOT??'/run/secrets',sources:{'scale.gateway':{kind:'file',relativePath:'scale_token'},[config.databaseUrlSecretRef]:{kind:'file',relativePath:'database_url'},[config.httpAuth.rotationSecretRef]:{kind:'file',relativePath:'auth_rotation_secret'}}});
const databaseUrl=(await resolver.getRequired(config.databaseUrlSecretRef)).reveal();
const rotationSecret=(await resolver.getRequired(config.httpAuth.rotationSecretRef)).reveal();
const database=createDatabase(databaseUrl,{queryCursorSecret:rotationSecret});
const environment=process.env.NODE_ENV==='development'?'development':process.env.NODE_ENV==='test'?'test':process.env.NODE_ENV==='staging'?'staging':'production';
await database.auth.assertEnvironmentSafe(environment);
const runtime=isolatedRuntimePolicy(process.env);
const trustedProxyAddresses=(process.env.HOME_HEALTH_TRUSTED_PROXY_ADDRESSES??'').split(',').map(value=>value.trim()).filter(Boolean);
const avatarConfig=resolveAvatarConfig(config);
if(environment==='production'&&trustedProxyAddresses.length===0)throw new Error('HOME_HEALTH_TRUSTED_PROXY_ADDRESSES is required in production');
const scaleHousehold=process.env.HOME_HEALTH_SCALE_HOUSEHOLD;
const scale=scaleHousehold ? {
  householdId:scaleHousehold, store:database.scale, token:(await resolver.getRequired('scale.gateway')).reveal().trim(),
} : undefined;
const app = buildServer({...(scale?{scale}:{}),authStore:database.auth,familyStore:database.familyHttp,rotationSecret,environment,allowedOrigins:config.httpAuth.allowedOrigins,sessionTtlSeconds:config.httpAuth.sessionTtlSeconds,rotationWindowSeconds:config.httpAuth.rotationWindowSeconds,rotationOverlapSeconds:config.httpAuth.rotationOverlapSeconds,lastSeenThrottleSeconds:config.httpAuth.lastSeenThrottleSeconds,previewRateLimitPerMinute:config.httpAuth.previewRateLimitPerMinute,redeemRateLimitPerMinute:config.httpAuth.redeemRateLimitPerMinute,attachmentStore:database.attachmentStore,messageStore:database.messageStore,queryStore:database.queries,eventStore:database.memberEvents,eventWakeups:database.memberEventWakeups,confirmationStore:database.confirmationHttp,memoryStore:database.memoryHttp,uiPreferencesService:database.uiPreferences,uiPreferencesStore:database.uiPreferencesHttp,avatarStorage:new AvatarStorage(avatarConfig.storageRoot),avatarMaxBytes:avatarConfig.maxBytes,avatarRateLimitPerMinute:avatarConfig.uploadRateLimitPerMinute,...(runtime.providersEnabled&&(environment==='development'||config.routes.text_to_speech)?{ttsStore:database.tts}:{}),sseMaxConnectionsPerSession:config.httpAuth.sseMaxConnectionsPerSession??2,sseHeartbeatMs:(config.httpAuth.sseHeartbeatSeconds??15)*1000,ssePollMs:(config.httpAuth.ssePollSeconds??2)*1000,sseSessionRevalidateMs:(config.httpAuth.sseSessionRevalidateSeconds??10)*1000,objectStorage:new LocalObjectStorage(config.attachments?.storageRoot??'/data/attachments',config.attachments?.allowedMediaTypes),attachmentMaxBytes:config.attachments?.maxBytes??25*1024*1024,attachmentRateLimitPerMinute:config.attachments?.uploadRateLimitPerMinute??30,messageRateLimitPerMinute:config.attachments?.messageRateLimitPerMinute??60},{publicRoot:process.env.HOME_HEALTH_PUBLIC_ROOT??'/app/public',trustedProxyAddresses});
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
