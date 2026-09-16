import { createKysely } from './client';
import { migrateDatabase } from './migrations';
/** A maintenance entrypoint; no query builder escapes the infrastructure package. */
export async function migrateDatabaseUrl(connectionString: string): Promise<void> {
  const database = createKysely(connectionString);
  try { await migrateDatabase(database); } finally { await database.destroy(); }
}
