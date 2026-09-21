export type IsolatedRuntimePolicy = Readonly<{
  isolated: boolean;
  providersEnabled: boolean;
  workerEnabled: boolean;
  remindersEnabled: boolean;
  webPushEnabled: boolean;
}>;

export function isolatedRuntimePolicy(env: Readonly<Record<string, string | undefined>>): IsolatedRuntimePolicy {
  const isolated = env.HOME_HEALTH_ISOLATED_RESTORE === '1';
  return {
    isolated,
    providersEnabled: !isolated,
    workerEnabled: !isolated,
    remindersEnabled: !isolated,
    webPushEnabled: !isolated,
  };
}

export function assertWorkerAllowed(env: Readonly<Record<string, string | undefined>>): void {
  if (!isolatedRuntimePolicy(env).workerEnabled) throw new Error('ISOLATED_RESTORE_WORKER_DISABLED');
}
