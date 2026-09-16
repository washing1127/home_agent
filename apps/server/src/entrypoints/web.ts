import { buildServer } from '../index';
const app = buildServer();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().catch(() => { process.exitCode = 1; });
  });
}
try {
  await app.listen({ host: '0.0.0.0', port: 3000 });
} catch {
  console.error('Web failed to start.');
  process.exitCode = 1;
}
