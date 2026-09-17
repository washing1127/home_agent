import { createDatabase } from '@home-health/infrastructure';
import { buildServer, FileEnvironmentSecretResolver, loadApplicationConfig } from '../index';
const config=await loadApplicationConfig(process.env.HOME_HEALTH_CONFIG_FILE??'/app/config/application.json');
const resolver=new FileEnvironmentSecretResolver({controlledRoot:process.env.HOME_HEALTH_SECRETS_ROOT??'/run/secrets',sources:{[config.databaseUrlSecretRef]:{kind:'file',relativePath:'database_url'},[config.httpAuth.rotationSecretRef]:{kind:'file',relativePath:'auth_rotation_secret'}}});
const database=createDatabase((await resolver.getRequired(config.databaseUrlSecretRef)).reveal());
const app = buildServer({authStore:database.auth,rotationSecret:(await resolver.getRequired(config.httpAuth.rotationSecretRef)).reveal(),allowedOrigins:config.httpAuth.allowedOrigins,sessionTtlSeconds:config.httpAuth.sessionTtlSeconds,rotationWindowSeconds:config.httpAuth.rotationWindowSeconds,rotationOverlapSeconds:config.httpAuth.rotationOverlapSeconds,lastSeenThrottleSeconds:config.httpAuth.lastSeenThrottleSeconds,previewRateLimitPerMinute:config.httpAuth.previewRateLimitPerMinute,redeemRateLimitPerMinute:config.httpAuth.redeemRateLimitPerMinute});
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
