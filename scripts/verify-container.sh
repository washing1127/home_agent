#!/usr/bin/env bash
# Uses synthetic data only. Never deletes host data or Docker volumes.
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
timeout_runner="$repo_root/scripts/fault-injection/run-with-timeout.sh"
command -v docker >/dev/null || { echo 'FAIL: Docker is required.' >&2; exit 1; }
# Refuse remote contexts, including environment overrides.
if [[ -n "${DOCKER_CONTEXT:-}" ]]; then
  docker_endpoint="$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')"
elif [[ -n "${DOCKER_HOST:-}" ]]; then
  docker_endpoint="$DOCKER_HOST"
else
  docker_endpoint="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
fi
case "$docker_endpoint" in
  unix://*) ;;
  *) echo 'FAIL: container verification requires a local Unix Docker socket.' >&2; exit 1 ;;
esac
docker info >/dev/null
docker compose version
export HOME_HEALTH_DATA_DIR
HOME_HEALTH_DATA_DIR="$(mktemp -d "${TMPDIR:-/tmp}/home-health-container.XXXXXX")"
export LOCAL_UID="$(id -u)" LOCAL_GID="$(id -g)"
[[ "$LOCAL_UID" != 0 ]] || { echo 'FAIL: run verification as a non-root user.' >&2; exit 1; }
export HOME_HEALTH_WEB_PORT=0
export HOME_HEALTH_IMAGE="home-health-agent:verify-$(date +%s)-$$"
project="home-health-verify-$$"
compose=(docker compose --project-name "$project" --file "$repo_root/deploy/compose/compose.dev.yaml")
umask 077
mkdir -p "$HOME_HEALTH_DATA_DIR"/{postgres,attachments,backups,config,secrets}
# Node is already required for the workspace; no password appears in args or logs.
synthetic_password="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
printf '%s' "$synthetic_password" > "$HOME_HEALTH_DATA_DIR/secrets/postgres_password"
printf 'postgresql://home_health_test:%s@postgres:5432/home_health_test' "$synthetic_password" > "$HOME_HEALTH_DATA_DIR/secrets/database_url"
node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))" > "$HOME_HEALTH_DATA_DIR/secrets/auth_rotation_secret"
cat > "$HOME_HEALTH_DATA_DIR/config/application.json" <<'JSON'
{
  "schemaVersion": 1,
  "householdTimezone": "Asia/Shanghai",
  "databaseUrlSecretRef": "database.connection.url",
  "httpAuth": {
    "allowedOrigins": ["https://health.example.invalid"],
    "sessionTtlSeconds": 7776000,
    "rotationWindowSeconds": 604800,
    "rotationOverlapSeconds": 300,
    "lastSeenThrottleSeconds": 300,
    "previewRateLimitPerMinute": 30,
    "redeemRateLimitPerMinute": 10,
    "rotationSecretRef": "auth.rotation.secret"
  },
  "providers": [],
  "routes": {}
}
JSON
cleanup() {
  result=$?
  trap - EXIT
  "${compose[@]}" down --timeout 30 >/dev/null 2>&1 || true
  echo "Evidence: synthetic database, attachment and secret files retained at $HOME_HEALTH_DATA_DIR"
  exit "$result"
}
trap cleanup EXIT
"${compose[@]}" config --quiet
"$timeout_runner" 900 "${compose[@]}" build web
"$timeout_runner" 180 "${compose[@]}" up --detach --wait --wait-timeout 120
check_runtime() {
  local web_id worker_id service uid
  web_id="$("${compose[@]}" ps -q web)"
  worker_id="$("${compose[@]}" ps -q worker)"
  [[ "$(docker inspect --format '{{.Image}}' "$web_id")" == "$(docker inspect --format '{{.Image}}' "$worker_id")" ]]
  for service in web worker postgres; do
    uid="$("${compose[@]}" exec -T "$service" id -u)"
    [[ "$uid" != 0 ]]
  done
  [[ -z "$("${compose[@]}" port postgres 5432 2>/dev/null || true)" ]]
  "${compose[@]}" exec -T web node -e "fetch('http://127.0.0.1:3000/health').then(async r=>{if(!r.ok||JSON.stringify(await r.json())!==JSON.stringify({status:'ok'}))process.exit(1)}).catch(()=>process.exit(1))"
  "${compose[@]}" exec -T web node -e "import('sharp').then(async({default:sharp})=>{const output=await sharp({create:{width:4,height:4,channels:4,background:{r:244,g:136,b:76,alpha:1}}}).resize(2,2).webp().toBuffer();const metadata=await sharp(output).metadata();if(metadata.format!=='webp'||metadata.width!==2||metadata.height!==2)process.exit(1)}).catch(error=>{console.error(error);process.exit(1)})"
  echo 'PASS: healthy Web, non-root services, shared Web/Worker image, PostgreSQL has no published port.'
  echo 'PASS: runtime image can normalize a synthetic image through sharp/libvips.'
}
check_persistence() {
  [[ "$("${compose[@]}" exec -T postgres psql -U home_health_test -d home_health_test -Atc 'SELECT marker FROM scaffold_smoke')" == synthetic-phase-0 ]]
  [[ "$("${compose[@]}" exec -T web cat /app/data/attachments/scaffold-marker.txt)" == synthetic-phase-0 ]]
  [[ "$("${compose[@]}" exec -T worker cat /app/data/attachments/scaffold-marker.txt)" == synthetic-phase-0 ]]
}
check_runtime
"${compose[@]}" exec -T postgres psql -U home_health_test -d home_health_test -v ON_ERROR_STOP=1 -c "CREATE TABLE scaffold_smoke (marker text NOT NULL); INSERT INTO scaffold_smoke VALUES ('synthetic-phase-0');" >/dev/null
"${compose[@]}" exec -T web node -e "require('node:fs').writeFileSync('/app/data/attachments/scaffold-marker.txt','synthetic-phase-0')"
"${compose[@]}" stop
"$timeout_runner" 180 "${compose[@]}" up --detach --wait --wait-timeout 120
check_persistence
echo 'PASS: database and attachment survive stop/start.'
"${compose[@]}" stop web worker
"${compose[@]}" rm --force web worker
"$timeout_runner" 180 "${compose[@]}" up --detach --wait --wait-timeout 120
check_runtime
check_persistence
echo 'PASS: database and attachment survive deletion and recreation of Web/Worker containers.'
"${compose[@]}" down --timeout 30
"$timeout_runner" 180 "${compose[@]}" up --detach --wait --wait-timeout 120
check_runtime
check_persistence
echo 'PASS: database and attachment survive complete Compose down/up without deleting volumes.'
echo 'PASS: container verification completed.'
