import { spawn } from 'node:child_process';

export type PgDumpInvocation = Readonly<{ executable: string; args: readonly string[]; env: Readonly<Record<string, string>>; outputFile: string }>;
export type PgDumpRunner = (invocation: PgDumpInvocation) => Promise<number>;

const defaultRunner: PgDumpRunner = invocation => new Promise((resolve, reject) => {
  const child = spawn(invocation.executable, [...invocation.args], { env: { PATH: process.env.PATH ?? '', ...invocation.env }, stdio: ['ignore', 'ignore', 'ignore'] });
  child.once('error', reject); child.once('close', code => resolve(code ?? 1));
});

export class PgDumpAdapter {
  constructor(private readonly options: Readonly<{ executable?: string; serviceFile?: string; serviceName?: string; databaseUrl?: string; passwordFile?: string; run?: PgDumpRunner }>) {
    if (!options.serviceFile && !options.databaseUrl) throw new Error('PG_DUMP_CONNECTION_REQUIRED');
  }
  async dump(outputFile: string, snapshotId?: string): Promise<void> {
    const run = this.options.run ?? defaultRunner;
    const exitCode = await run({
      executable: this.options.executable ?? 'pg_dump',
      args: ['--format=custom', '--file', outputFile, ...(this.options.serviceFile ? ['--dbname', this.options.serviceName ?? 'home_health_backup'] : []), ...(snapshotId ? ['--snapshot', snapshotId] : [])],
      env: { ...(this.options.serviceFile ? { PGSERVICEFILE: this.options.serviceFile } : {}), ...(this.options.databaseUrl ? { PGDATABASE: this.options.databaseUrl } : {}), ...(this.options.passwordFile ? { PGPASSFILE: this.options.passwordFile } : {}) }, outputFile,
    });
    if (exitCode !== 0) throw new Error('BACKUP_DATABASE_DUMP_FAILED');
  }
}
