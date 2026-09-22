#!/usr/bin/env bash
# Runs synthetic fault drills only. The caller supplies an isolated test database.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
runner="$repo_root/scripts/fault-injection/run-with-timeout.sh"
deadline="${HOME_HEALTH_DRILL_TIMEOUT_SECONDS:-600}"
: "${TEST_DATABASE_URL:?TEST_DATABASE_URL must point to an isolated local test database}"
case "$TEST_DATABASE_URL" in
  postgresql://*@127.0.0.1:*/*|postgresql://*@localhost:*/*) ;;
  *) echo 'Fault drills refuse non-local database URLs.' >&2; exit 2 ;;
esac

cd "$repo_root"
"$runner" "$deadline" pnpm exec vitest run \
  packages/application/test/task-runtime.test.ts \
  packages/application/test/provider-routing.test.ts \
  packages/application/test/memories-confirmations.test.ts
"$runner" "$deadline" pnpm exec vitest run --config vitest.integration.config.ts \
  apps/server/test/integration/task-recovery.test.ts \
  apps/server/test/integration/process-crash-recovery.test.ts \
  apps/server/test/integration/agent-worker.test.ts \
  apps/server/test/integration/provider-calls.test.ts \
  apps/server/test/integration/agent-interruption.test.ts \
  apps/server/test/integration/sse-route.test.ts \
  apps/server/test/integration/push-unknown.test.ts \
  apps/server/test/integration/attachment-pipeline.test.ts \
  apps/server/test/integration/attachment-http.test.ts
echo 'PASS: local synthetic fault drills completed.'
