#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${TEST_DATABASE_URL:-}" ]]; then
  echo 'TEST_DATABASE_URL must point to an isolated local test database.' >&2
  exit 2
fi
case "$TEST_DATABASE_URL" in
  postgresql://*@127.0.0.1:*/*_test|postgresql://*@localhost:*/*_test) ;;
  *) echo 'Backup drill refuses non-local or non-test database URLs.' >&2; exit 2 ;;
esac

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source_container="${HOME_HEALTH_TEST_POSTGRES_CONTAINER:-home-health-database-test-postgres-1}"
postgres_image="${POSTGRES_IMAGE:-postgres:17.7-bookworm}"
restic_image="${RESTIC_IMAGE:-restic/restic:0.18.1}"
drill_id="home-health-restore-drill-$$"
work_root="$(mktemp -d "/tmp/home-health-backup-drill.XXXXXX")"
attachment_root="$work_root/source-attachments"
staging="$work_root/staging"
repository="$work_root/repository"
restored="$work_root/restored"
password_file="$work_root/restic-password"
restore_container="${drill_id}-postgres"
restic_container="${drill_id}-restic"

cleanup() {
  docker rm -f "$restore_container" >/dev/null 2>&1 || true
  docker rm -f "$restic_container" >/dev/null 2>&1 || true
  rm -rf "$work_root"
}
trap cleanup EXIT
mkdir -p "$attachment_root" "$staging/attachments" "$repository" "$restored"
printf 'synthetic-stage-16-restic-password\n' > "$password_file"
chmod 600 "$password_file"

cd "$repo_root"
fixture_json="$(pnpm exec tsx apps/server/test/fixtures/backup-restore-drill.ts "$attachment_root")"
docker exec "$source_container" pg_dump -U home_health_test -d home_health_test --format=custom > "$staging/database.dump"
cp -R "$attachment_root/." "$staging/attachments"
printf '%s\n' "$fixture_json" > "$staging/fixture.json"

docker run -d --name "$restic_container" --entrypoint sh "$restic_image" -c 'sleep 600' >/dev/null
docker exec "$restic_container" mkdir -p /data /repo /restore /run
docker cp "$staging/." "$restic_container:/data"
docker cp "$password_file" "$restic_container:/run/restic-password"
docker exec -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD_FILE=/run/restic-password "$restic_container" restic init >/dev/null
backup_json="$(docker exec -w /data -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD_FILE=/run/restic-password "$restic_container" restic backup --json .)"
snapshot_id="$(node -e 'const lines=process.argv[1].trim().split("\n");const row=JSON.parse(lines.at(-1));if(!row.snapshot_id)process.exit(2);process.stdout.write(row.snapshot_id)' "$backup_json")"
docker exec -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD_FILE=/run/restic-password "$restic_container" restic restore "$snapshot_id" --target /restore >/dev/null
docker cp "$restic_container:/restore/." "$restored"
restored_root="$(dirname "$(find "$restored" -name fixture.json -type f -print -quit)")"
[[ -f "$restored_root/database.dump" ]] || { echo 'Restored database dump is missing.' >&2; exit 3; }

docker run -d --name "$restore_container" --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=home_health_restore -e POSTGRES_PASSWORD=restore_test_only -e POSTGRES_DB=home_health_restore "$postgres_image" >/dev/null
for _ in $(seq 1 60); do
  docker exec "$restore_container" pg_isready -U home_health_restore -d home_health_restore >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$restore_container" pg_isready -U home_health_restore -d home_health_restore >/dev/null
docker cp "$restored_root/database.dump" "$restore_container:/tmp/database.dump"
docker exec "$restore_container" pg_restore -U home_health_restore -d home_health_restore --exit-on-error --no-owner /tmp/database.dump
counts="$(docker exec "$restore_container" psql -U home_health_restore -d home_health_restore -X -Atc "SELECT (SELECT count(*) FROM households)||','||(SELECT count(*) FROM members)||','||(SELECT count(*) FROM attachment_blobs)||','||(SELECT count(*) FROM attachments)")"
[[ "$counts" == '1,2,1,1' ]] || { echo "Unexpected restored counts: $counts" >&2; exit 3; }
expected_sha="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).sha256)' "$fixture_json")"
storage_key="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).storageKey)' "$fixture_json")"
actual_sha="$(shasum -a 256 "$restored_root/attachments/$storage_key" | awk '{print $1}')"
[[ "$actual_sha" == "$expected_sha" ]] || { echo 'Restored attachment checksum mismatch.' >&2; exit 3; }

printf 'PASS: encrypted restic snapshot %s restored into an empty isolated PostgreSQL container.\n' "$snapshot_id"
printf 'PASS: restored counts households,members,attachment_blobs,attachments=%s and attachment sha256=%s.\n' "$counts" "$actual_sha"
