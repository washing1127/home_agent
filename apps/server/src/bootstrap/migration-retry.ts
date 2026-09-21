export type MigrationRetryOptions = Readonly<{
  attempts: number;
  delayMs: number;
  wait?: (delayMs: number) => Promise<void>;
}>;

const defaultWait = (delayMs: number) => new Promise<void>(resolve => setTimeout(resolve, delayMs));

export async function migrateWithRetry(migrate: () => Promise<void>, options: MigrationRetryOptions): Promise<void> {
  const wait = options.wait ?? defaultWait;
  for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
    try {
      await migrate();
      return;
    } catch (error) {
      if (attempt === options.attempts) throw error;
      await wait(options.delayMs);
    }
  }
}
