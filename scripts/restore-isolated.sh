#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 3 ]] || { echo 'Usage: restore-isolated.sh <snapshot-id> <empty-target-directory> <empty-test-database-url-file>' >&2; exit 2; }
snapshot_id="$1"
target="$2"
database_url_file="$3"
[[ "$snapshot_id" =~ ^[A-Za-z0-9_-]{1,128}$ ]] || { echo 'Invalid snapshot id.' >&2; exit 2; }
[[ -d "$target" && -z "$(find "$target" -mindepth 1 -maxdepth 1 -print -quit)" ]] || { echo 'Target must be an existing empty directory.' >&2; exit 2; }
[[ -f "$database_url_file" ]] || { echo 'Database URL file is required.' >&2; exit 2; }
: "${RESTIC_REPOSITORY_FILE:?RESTIC_REPOSITORY_FILE is required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE is required}"

umask 077
restic restore "$snapshot_id" --target "$target"
node --input-type=module - "$target" <<'NODE'
import { createHash } from 'node:crypto';
import { readFile, lstat, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
const root=await realpath(resolve(process.argv[2]));
const manifest=JSON.parse(await readFile(resolve(root,'manifest.json'),'utf8'));
if(manifest.schemaVersion!==1||typeof manifest.recoveryPointId!=='string')throw new Error('Invalid backup manifest');
const safe=async(relative)=>{if(typeof relative!=='string'||relative.startsWith('/')||relative.includes('..'))throw new Error('Unsafe restore path');const lexical=resolve(root,relative);if(!lexical.startsWith(`${root}${sep}`))throw new Error('Unsafe restore path');const path=await realpath(lexical);if(!path.startsWith(`${root}${sep}`))throw new Error('Unsafe restore path');return path;};
const digest=async(path)=>createHash('sha256').update(await readFile(path)).digest('hex');
const dump=await safe(manifest.database.dumpFile),dumpInfo=await lstat(dump);
if(!dumpInfo.isFile()||dumpInfo.isSymbolicLink()||await digest(dump)!==manifest.database.sha256)throw new Error('Database dump checksum mismatch');
const attachmentManifest=await safe(manifest.files.manifestFile),attachmentBytes=await readFile(attachmentManifest);
if(createHash('sha256').update(attachmentBytes).digest('hex')!==manifest.files.manifestSha256)throw new Error('Attachment manifest checksum mismatch');
const entries=JSON.parse(attachmentBytes);if(entries.length!==manifest.files.attachmentCount)throw new Error('Attachment count mismatch');
for(const entry of entries){const path=await safe(entry.relativePath),info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.size!==entry.sizeBytes||await digest(path)!==entry.sha256)throw new Error('Attachment checksum mismatch');}
NODE

database_url="$(cat "$database_url_file")"
table_count="$(PGDATABASE="$database_url" psql -X -Atc "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")"
[[ "$table_count" == 0 ]] || { echo 'Target database must be empty.' >&2; exit 3; }
PGDATABASE="$database_url" pg_restore --exit-on-error --no-owner "$target/database.dump"
PGDATABASE="$database_url" psql -X -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT count(*) FROM households;
SELECT count(*) FROM members;
SELECT count(*) FROM messages;
SELECT count(*) FROM source_items;
SELECT count(*) FROM memories;
SELECT count(*) FROM reminders;
SELECT count(*) FROM task_records;
DO $$BEGIN
  IF EXISTS (SELECT 1 FROM attachments a LEFT JOIN attachment_blobs b ON b.id=a.blob_id AND b.household_id=a.household_id WHERE b.id IS NULL) THEN
    RAISE EXCEPTION 'dangling attachment blob reference';
  END IF;
  IF EXISTS (SELECT 1 FROM memories m LEFT JOIN memory_versions v ON v.id=m.current_version_id AND v.memory_id=m.id AND v.household_id=m.household_id WHERE m.current_version_id IS NOT NULL AND v.id IS NULL) THEN
    RAISE EXCEPTION 'dangling memory version reference';
  END IF;
  IF EXISTS (SELECT 1 FROM reminders r LEFT JOIN reminder_versions v ON v.id=r.current_version_id AND v.reminder_id=r.id AND v.household_id=r.household_id WHERE r.current_version_id IS NOT NULL AND v.id IS NULL) THEN
    RAISE EXCEPTION 'dangling reminder version reference';
  END IF;
END$$;
UPDATE device_sessions SET revoked_at=COALESCE(revoked_at, now());
COMMIT;
SQL
cat > "$target/isolated-runtime.json" <<'JSON'
{"schemaVersion":1,"providersEnabled":false,"workerEnabled":false,"remindersEnabled":false,"webPushEnabled":false}
JSON
cat > "$target/isolated-runtime.env" <<'ENV'
HOME_HEALTH_ISOLATED_RESTORE=1
ENV
echo 'Isolated restore completed with all external side effects disabled.'
