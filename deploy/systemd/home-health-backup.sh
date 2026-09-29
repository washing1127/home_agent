#!/bin/bash
set -eu

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE is required}"
: "${HOME_HEALTH_DATA_ROOT:=/var/lib/home-health-agent}"
: "${HOME_HEALTH_CONFIG_ROOT:=/etc/home-health-agent/config}"
: "${HOME_HEALTH_APPLICATION_VERSION:?HOME_HEALTH_APPLICATION_VERSION is required}"
: "${HOME_HEALTH_MIGRATION_VERSION:?HOME_HEALTH_MIGRATION_VERSION is required}"
: "${HOME_HEALTH_CONFIG_VERSION:?HOME_HEALTH_CONFIG_VERSION is required}"
: "${POSTGRES_VERSION:=17}"

umask 077
recovery_point="$(date -u +%Y%m%dT%H%M%SZ)-$$"
staging="${HOME_HEALTH_DATA_ROOT}/backup-staging/${recovery_point}"
mkdir -p "$staging"
cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  case "$staging" in
    "${HOME_HEALTH_DATA_ROOT}/backup-staging/"*) ;;
    *) printf '%s\n' 'Refusing to clean an unexpected staging path.' >&2; exit 1 ;;
  esac
  if [ "$status" -eq 0 ]; then
    rm -rf -- "$staging"
  else
    printf 'Backup failed; retained staging directory: %s\n' "$staging" >&2
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

/usr/bin/docker compose --project-name home-health \
  --file deploy/compose/compose.yaml \
  --file deploy/compose/compose.production.yaml \
  exec -T postgres pg_dump --username=home_health --dbname=home_health --format=custom \
  >"$staging/database.dump"

test -s "$staging/database.dump"
attachments_root="${HOME_HEALTH_DATA_ROOT}/attachments"
: >"$staging/attachments.ndjson"
while IFS= read -r -d '' attachment; do
  relative_path="${attachment#"$attachments_root"/}"
  size_bytes="$(stat --format=%s "$attachment")"
  digest="$(sha256sum "$attachment" | cut -d ' ' -f 1)"
  jq -cn --arg path "attachments/$relative_path" --argjson size "$size_bytes" --arg sha "$digest" \
    '{relativePath:$path,sizeBytes:$size,sha256:$sha}' >>"$staging/attachments.ndjson"
done < <(find "$attachments_root" -type f -print0 | sort -z)
jq -cs '.' "$staging/attachments.ndjson" >"$staging/attachments.json"
rm "$staging/attachments.ndjson"
database_sha="$(sha256sum "$staging/database.dump" | cut -d ' ' -f 1)"
attachments_sha="$(sha256sum "$staging/attachments.json" | cut -d ' ' -f 1)"
attachment_count="$(jq 'length' "$staging/attachments.json")"
attachment_bytes="$(jq '[.[].sizeBytes] | add // 0' "$staging/attachments.json")"
printf '%s\n' "$recovery_point" >"$staging/recovery-point-id"
restic_version="$(/usr/bin/restic version | awk '{print $2; exit}')"
jq -n \
  --arg recoveryPointId "$recovery_point" \
  --arg createdAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg applicationVersion "$HOME_HEALTH_APPLICATION_VERSION" \
  --arg postgresVersion "$POSTGRES_VERSION" \
  --arg migrationVersion "$HOME_HEALTH_MIGRATION_VERSION" \
  --arg databaseSha "$database_sha" \
  --argjson attachmentCount "$attachment_count" \
  --argjson totalBytes "$attachment_bytes" \
  --arg attachmentsSha "$attachments_sha" \
  --arg configVersion "$HOME_HEALTH_CONFIG_VERSION" \
  --arg resticVersion "$restic_version" \
  '{schemaVersion:1,recoveryPointId:$recoveryPointId,createdAt:$createdAt,applicationVersion:$applicationVersion,database:{postgresVersion:$postgresVersion,migrationVersion:$migrationVersion,dumpFile:"database.dump",sha256:$databaseSha},files:{attachmentCount:$attachmentCount,totalBytes:$totalBytes,manifestFile:"attachments.json",manifestSha256:$attachmentsSha,includesRebuildableDerivatives:false},configuration:{configVersion:$configVersion,secretNamesOnly:["auth.rotation.secret","database.connection.url","provider.deepseek.api_key","provider.siliconflow.api_key"]},backupTool:{adapter:"restic",version:$resticVersion,snapshotId:$recoveryPointId}}' \
  >"$staging/backup-manifest.json"

/usr/bin/restic backup \
  --tag home-health \
  --tag "recovery-point=${recovery_point}" \
  "$staging" "${HOME_HEALTH_DATA_ROOT}/attachments" "$HOME_HEALTH_CONFIG_ROOT"
/usr/bin/restic check --read-data-subset=5%
/usr/bin/restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --prune
