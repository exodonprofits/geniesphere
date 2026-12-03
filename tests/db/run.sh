#!/usr/bin/env bash
# Runs migrations 0013-0030 and their RLS/guard tests on a throwaway local Postgres.
# Usage: tests/db/run.sh   (needs Postgres 16 binaries; runs as user postgres)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
bin="${PG_BIN:-/usr/lib/postgresql/16/bin}"
work="$(mktemp -d)"
chmod 755 "$work"
as_pg() { if [ "$(id -un)" = postgres ]; then "$@"; else su postgres -s /bin/bash -c "$(printf '%q ' "$@")"; fi; }
cleanup() { as_pg "$bin/pg_ctl" -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
chown postgres "$work" 2>/dev/null || true
as_pg "$bin/initdb" -D "$work/data" -U postgres -A trust >/dev/null
as_pg "$bin/pg_ctl" -D "$work/data" -o "-k $work -c listen_addresses=''" -l "$work/log" -w start >/dev/null
psql_run() { as_pg "$bin/psql" -h "$work" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 "$@"; }
psql_run -f "$here/bootstrap.sql"
psql_run -f "$here/core_prod_tables.sql"
psql_run -f "$here/core_prod_rules.sql"
psql_run -f "$repo/supabase/migrations/0013_benefits.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0014_benefits_catalog_verified_2026_11.sql"
psql_run -f "$repo/supabase/migrations/0015_benefits_guard_search_path.sql"
psql_run -f "$repo/supabase/migrations/0016_geniesphere_members_only.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0017_benefits_catalog_enrollment_2026_11.sql"
psql_run -f "$repo/supabase/migrations/0018_benefits_catalog_chase_credits_2026_11.sql"
psql_run -f "$repo/supabase/migrations/0019_household_advisers.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0020_household_vendors.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0021_household_activity.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0022_daily_briefing.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0023_grocery_stores_setup.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0024_household_routines.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0025_household_agents.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0026_home_assets_edit.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0027_finance_genie.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0028_family_documents.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0029_insurance_mission.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -f "$repo/supabase/migrations/0030_start_view.sql" 2>&1 | { grep -v "does not exist, skipping" || true; }
psql_run -o /dev/null -f "$here/benefits_rls.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/advisers_rls.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/vendors_activity.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/briefing.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/stores_setup.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/routines.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/agents.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/assets_edit.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/finance_genie.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/family_documents.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/insurance_mission.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
psql_run -o /dev/null -f "$here/start_view.sql" 2>&1 | sed -n -e "s/.*NOTICE:  //p" -e "/ERROR/p"
echo "DB tests: PASS"
