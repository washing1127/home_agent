import type { Kysely } from 'kysely';
import type { DatabaseSchema } from './schema';
import { createRepositories, type Repositories } from './repositories';
export type UnitOfWork = <Result>(work: (repositories: Repositories) => Promise<Result>) => Promise<Result>;
/** Commit/rollback belongs here; services compose repository primitives atomically. */
export function createUnitOfWork(db: Kysely<DatabaseSchema>): UnitOfWork {
  return async (work) => db.transaction().execute(async (transaction) => work(createRepositories(transaction)));
}
