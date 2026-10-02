import { access, readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { parseApplicationConfig } from '../../src/index';

const read = (path: string) => readFile(path, 'utf8');

describe('production deployment artifacts', () => {
  test('compose fixes image identity and hardens every long-running service', async () => {
    const [base, production] = await Promise.all([
      read('deploy/compose/compose.yaml'),
      read('deploy/compose/compose.production.yaml'),
    ]);
    expect(base).toContain('HOME_HEALTH_IMAGE:?');
    expect(base).toContain('read_only: true');
    expect(base).toContain('no-new-privileges:true');
    expect(base).toContain('cap_drop: [ALL]');
    expect(base).toContain('stop_grace_period:');
    expect(base).toContain('healthcheck:');
    expect(base).not.toMatch(/postgres:[\s\S]*ports:/);
    expect(production).toContain('127.0.0.1:${HOME_HEALTH_WEB_PORT:-3000}:3000');
    expect(production).toContain('restart: unless-stopped');
  });

  test('compose grants each process only the secrets it consumes', async () => {
    const compose = await read('deploy/compose/compose.yaml');
    const services = compose.slice(compose.indexOf('services:'), compose.indexOf('\nsecrets:'));
    const block = (name: string, next: string) => services.slice(services.indexOf(`  ${name}:`), services.indexOf(`  ${next}:`));
    expect(block('web', 'worker')).toContain('secrets: [database_url, auth_rotation_secret]');
    expect(block('web', 'worker')).not.toMatch(/deepseek_api_key|siliconflow_api_key/);
    expect(block('worker', 'migrate')).toContain('secrets: [database_url, deepseek_api_key, siliconflow_api_key]');
    expect(block('worker', 'migrate')).not.toContain('auth_rotation_secret');
    expect(block('migrate', 'postgres')).toContain('secrets: [database_url]');
    expect(block('migrate', 'postgres')).not.toMatch(/auth_rotation_secret|deepseek_api_key|siliconflow_api_key/);
  });

  test('compose keeps tmpfs mount options inside each YAML list item', async () => {
    const compose = await read('deploy/compose/compose.yaml');
    expect(compose).not.toContain('tmpfs: [');
    expect(compose).toContain('- "/tmp:size=32m,mode=1777"');
    expect(compose).toContain('- "/run/postgresql:size=8m"');
  });

  test('backup timer serializes jobs, bounds execution and retains failed staging', async () => {
    const [service, script] = await Promise.all([
      read('deploy/systemd/home-health-backup.service'),
      read('deploy/systemd/home-health-backup.sh'),
    ]);
    expect(service).toContain('/usr/bin/flock --nonblock /run/lock/home-health-backup.lock');
    expect(service).toMatch(/TimeoutStartSec=\d+/);
    expect(script).toContain('backup-manifest.json');
    expect(script).toContain('attachments.json');
    expect(script).toContain('Backup failed; retained staging directory:');
    expect(script).not.toContain("trap 'rm -rf \"$staging\"' EXIT");
  });

  test('reverse proxy template declares TLS inputs and documents trusted proxy limits', async () => {
    const [nginx, runbook] = await Promise.all([
      read('deploy/reverse-proxy/nginx.example.conf'),
      read('docs/计划/家庭健康助理-v1-部署与回滚手册.md'),
    ]);
    expect(nginx).toContain('ssl_certificate ');
    expect(nginx).toContain('ssl_certificate_key ');
    expect(runbook).toContain('trustProxy');
    expect(runbook).toContain('127.0.0.1');
  });

  test('ships an exact runtime JSON template and executable wrappers', async () => {
    const runtime = parseApplicationConfig(await read('deploy/config/application.example.json')) as Record<string, unknown>;
    expect(runtime).toMatchObject({ schemaVersion: 1, householdTimezone: 'Asia/Shanghai' });
    expect(Array.isArray(runtime.providers)).toBe(true);
    expect(runtime.providers).not.toHaveLength(0);
    const [{ mode: entrypointMode }, { mode: backupMode }] = await Promise.all([
      import('node:fs/promises').then(({ stat }) => stat('deploy/docker/entrypoint.sh')),
      import('node:fs/promises').then(({ stat }) => stat('deploy/systemd/home-health-backup.sh')),
    ]);
    expect(entrypointMode & 0o111).not.toBe(0);
    expect(backupMode & 0o111).not.toBe(0);
  });

  test('ships reviewable backup, proxy, config and rollback material without secret values', async () => {
    const paths = [
      'deploy/docker/entrypoint.sh',
      'deploy/systemd/home-health-backup.service',
      'deploy/systemd/home-health-backup.sh',
      'deploy/systemd/home-health-backup.timer',
      'deploy/reverse-proxy/nginx.example.conf',
      'deploy/reverse-proxy/caddy.example',
      'deploy/config/application.example.yaml',
      'deploy/secrets/secrets.example',
      'docs/计划/家庭健康助理-v1-部署与回滚手册.md',
    ];
    await Promise.all(paths.map(path => expect(access(path)).resolves.toBeUndefined()));
    const joined = (await Promise.all(paths.map(read))).join('\n');
    expect(joined).toContain('RESTIC_PASSWORD_FILE');
    expect(joined).toContain('client_max_body_size 25m');
    expect(joined).toContain('reverse_proxy 127.0.0.1:3000');
    expect(joined).toContain('禁止删除卷');
    expect(joined).not.toMatch(/(?:sk-|Bearer )[A-Za-z0-9_-]{12,}/);
  });
});
