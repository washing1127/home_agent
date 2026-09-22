#!/usr/bin/env bash
set -uo pipefail

if [[ $# -lt 2 || ! "$1" =~ ^[1-9][0-9]*$ ]]; then
  echo 'Usage: run-with-timeout.sh <positive-seconds> <command> [args...]' >&2
  exit 2
fi

deadline="$1"
shift
exec node --input-type=module - "$deadline" "$@" <<'NODE'
import { spawn } from 'node:child_process';
const [, , seconds, command, ...args] = process.argv;
const child = spawn(command, args, { stdio: 'inherit', detached: true });
let timedOut = false;
const terminate = (signal) => { if (child.pid) { try { process.kill(-child.pid, signal); } catch {} } };
const timer = setTimeout(() => {
  timedOut = true;
  terminate('SIGTERM');
  setTimeout(() => terminate('SIGKILL'), 2_000).unref();
}, Number(seconds) * 1_000);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { terminate(signal); process.exit(128); });
child.once('error', error => { clearTimeout(timer); console.error(error.message); process.exit(127); });
child.once('exit', (code, signal) => {
  clearTimeout(timer);
  if (timedOut) { console.error(`Command exceeded ${seconds}s deadline.`); process.exit(124); }
  process.exit(code ?? (signal ? 128 : 1));
});
NODE
