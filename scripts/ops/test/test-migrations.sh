#!/usr/bin/env bash
# Test supabase/migrations against a throwaway local Postgres (no Supabase account needed):
# applies stubs for Supabase's built-in schemas, runs migrate.sh twice (second run must apply nothing),
# then runs the Row Level Security checks.  Usage: scripts/ops/test/test-migrations.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PGBIN=$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)
TMP=$(mktemp -d)
RUN=()
if [ "$(id -u)" = 0 ]; then chown postgres "$TMP"; RUN=(runuser -u postgres --); fi
cleanup() { "${RUN[@]}" "$PGBIN/pg_ctl" -D "$TMP/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT
"${RUN[@]}" "$PGBIN/initdb" -D "$TMP/data" -U postgres -A trust >/dev/null
"${RUN[@]}" "$PGBIN/pg_ctl" -D "$TMP/data" -o "-k $TMP -c listen_addresses=''" -l "$TMP/log" -w start >/dev/null
export SUPABASE_DB_URL="postgresql://postgres@/postgres?host=$TMP"
psql "$SUPABASE_DB_URL" -X -q -v ON_ERROR_STOP=1 -f "$ROOT/scripts/ops/test/supabase-stubs.sql" 2>&1 | grep -v -E "wal_level|HINT" || true
"$ROOT/scripts/ops/migrate.sh"
"$ROOT/scripts/ops/migrate.sh" | tail -1
psql "$SUPABASE_DB_URL" -X -q -v ON_ERROR_STOP=1 -f "$ROOT/scripts/ops/test/rls-test.sql" 2>&1 | grep -E "ok:|FAILED|ERROR|PASSED" | sed 's/^psql:[^ ]* NOTICE:  /  /'
