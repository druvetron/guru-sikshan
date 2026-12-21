#!/usr/bin/env bash
# Restore a backup made by scripts/backup.sh into a database.
#
#   scripts/restore.sh backups/guru-sikshan-<stamp>.dump postgresql://...target
#
# Restore into a NEW or staging database first and check it (see docs/OPERATIONS.md),
# never straight over production. The target needs the migrations' extensions
# (vector) available; a fresh Supabase project has them.
set -euo pipefail
dump="${1:?Usage: scripts/restore.sh <dump file> <target database URL>}"
target="${2:?Usage: scripts/restore.sh <dump file> <target database URL>}"
[[ -f "$dump" ]] || { echo "No such file: $dump"; exit 1; }

read -r -p "Restore $(basename "$dump") into the target database? Existing app tables there are replaced. Type yes: " ok
[[ "$ok" == "yes" ]] || { echo "Cancelled."; exit 1; }

dir="$(cd "$(dirname "$dump")" && pwd)"
# --clean only when the target already has app tables (on an empty database it
# just prints "does not exist" errors for every trigger)
existing="$(docker run --rm --network host postgres:17-alpine psql "$target" -tAc \
  "select count(*) from pg_tables where schemaname = 'public'")"
clean=()
[[ "$existing" != "0" ]] && clean=(--clean --if-exists)
docker run --rm --network host -v "$dir:/backups" postgres:17-alpine \
  pg_restore --dbname="$target" ${clean[@]+"${clean[@]}"} --no-owner --no-privileges \
  --schema=public "/backups/$(basename "$dump")"

echo "Restored. Now check row counts:"
docker run --rm --network host postgres:17-alpine psql "$target" -c \
  "select 'teachers' t, count(*) from public.teachers union all select 'training_modules', count(*) from public.training_modules union all select 'module_chunks', count(*) from public.module_chunks union all select 'assistant_sessions', count(*) from public.assistant_sessions;"
