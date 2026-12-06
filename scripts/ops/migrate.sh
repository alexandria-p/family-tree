#!/usr/bin/env bash
# Apply supabase/migrations/*.sql to the database, in order, each exactly once.
# Applied versions are recorded in public.schema_migrations. Each file runs in one transaction,
# so a failing migration changes nothing.
#
#   SUPABASE_DB_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres' \
#     scripts/ops/migrate.sh            # apply pending migrations
#   scripts/ops/migrate.sh --dry-run    # only list pending migrations
#
# Use the *session pooler* connection string: GitHub's runners have no IPv6, and the direct
# db.<ref>.supabase.co host is IPv6-only on the free plan.
set -euo pipefail

: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL (Supabase → Connect → Session pooler)}"
DIR="$(cd "$(dirname "$0")/../../supabase/migrations" && pwd)"
DRY=${1:-}
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"
PSQL=(psql "$SUPABASE_DB_URL" -X -q -v ON_ERROR_STOP=1 --no-psqlrc)

"${PSQL[@]}" -c "create table if not exists public.schema_migrations (version text primary key, applied_at timestamptz not null default now());
alter table public.schema_migrations enable row level security;
revoke all on public.schema_migrations from anon, authenticated;" >/dev/null

applied=$("${PSQL[@]}" -At -c "select version from public.schema_migrations")
pending=0
for f in "$DIR"/*.sql; do
  v=$(basename "$f" .sql)
  if grep -qxF "$v" <<<"$applied"; then
    echo "✓ $v (already applied)"
    continue
  fi
  pending=$((pending + 1))
  if [ "$DRY" = "--dry-run" ]; then
    echo "• $v (pending)"
    continue
  fi
  echo "→ applying $v"
  "${PSQL[@]}" --single-transaction -f "$f" -c "insert into public.schema_migrations (version) values ('$v')"
  echo "✓ $v applied"
done
echo "$pending migration(s) ${DRY:+pending}${DRY:-applied}."
