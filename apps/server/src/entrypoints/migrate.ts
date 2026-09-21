import { readFile } from 'node:fs/promises';
import { migrateDatabaseUrl } from '@home-health/infrastructure';
import { migrateWithRetry } from '../bootstrap/migration-retry';

const path = process.env.DATABASE_URL_FILE ?? '/run/secrets/database_url';

try {
  const databaseUrl = (await readFile(path, 'utf8')).trim();
  await migrateWithRetry(() => migrateDatabaseUrl(databaseUrl), { attempts: 5, delayMs: 1000 });
} catch {
  console.error('Database migration failed.');
  process.exitCode = 1;
}
