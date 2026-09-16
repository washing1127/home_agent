import Fastify from 'fastify';

export { loadApplicationConfig, parseApplicationConfig } from './bootstrap/config';
export {
  FileEnvironmentSecretResolver,
  SecretValue,
  type FileEnvironmentSecretResolverOptions,
  type SecretName,
  type SecretResolver,
  type SecretSource,
} from './bootstrap/secrets';

export function buildServer() {
  const app = Fastify({ logger: false });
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
  return app;
}
