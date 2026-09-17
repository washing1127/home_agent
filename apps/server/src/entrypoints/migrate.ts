import { readFile } from 'node:fs/promises';
import { migrateDatabaseUrl } from '@home-health/infrastructure';

const path = process.env.DATABASE_URL_FILE ?? '/run/secrets/database_url';

try {
  const databaseUrl = (await readFile(path, 'utf8')).trim();
  await migrateDatabaseUrl(databaseUrl);
} catch {
  console.error('Database migration failed.');
  process.exitCode = 1;
}
