#!/usr/bin/env bash
# Back up the Guru Sikshan database (schema + data) to backups/<timestamp>.dump
# and, optionally, the uploaded PDFs.
#
#   SUPABASE_DB_URL=postgresql://... scripts/backup.sh            (or set it in .env)
#   scripts/backup.sh --with-files                                 also copies storage files
#
# Uses pg_dump from a Postgres 17 Docker image, so nothing needs installing.
# Keep at least 7 daily and 4 weekly copies somewhere other than the server.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -z "${SUPABASE_DB_URL:-}" && -f .env ]]; then
  SUPABASE_DB_URL="$(grep -E '^SUPABASE_DB_URL=' .env | cut -d= -f2- || true)"
fi
: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL (Supabase → Project settings → Database → URI)}"

mkdir -p backups
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="backups/guru-sikshan-${stamp}.dump"

# public schema = all app tables; storage.objects = the index of uploaded files
docker run --rm --network host -v "$PWD/backups:/backups" postgres:17-alpine \
  pg_dump "$SUPABASE_DB_URL" --format=custom --no-owner --no-privileges \
  --schema=public --file="/backups/$(basename "$out")"

echo "Database backup: $out ($(du -h "$out" | cut -f1))"

if [[ "${1:-}" == "--with-files" ]]; then
  node scripts/backup-storage.mjs "backups/storage-${stamp}"
fi

# keep the 30 newest database dumps here
ls -1t backups/guru-sikshan-*.dump 2>/dev/null | tail -n +31 | xargs -r rm -f
