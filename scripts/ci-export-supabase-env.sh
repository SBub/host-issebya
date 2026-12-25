#!/usr/bin/env bash
# CI RUNNER ONLY (.github/workflows/ci.yml, jobs `db`, `e2e` and `old-code-new-schema`). Never run
# it on a developer machine: it belongs to the runner that ci-start-supabase.sh prepared.
#
# Exports the running local stack's URL, anon key and mail catcher URL for the integration and e2e tests. A
# fresh supabase start loads supabase/templates, so the 6-digit OTP template is active. The values
# are written to GITHUB_ENV, never echoed.
set -e

status="$(supabase status -o env)"
read_var() {
  printf '%s\n' "$status" | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" | head -n 1
}
api_url="$(read_var API_URL)"
anon_key="$(read_var ANON_KEY)"
mailpit_url="$(read_var MAILPIT_URL)"
if [ -z "$mailpit_url" ]; then
  mailpit_url="$(read_var INBUCKET_URL)"
fi
if [ -z "$api_url" ] || [ -z "$anon_key" ] || [ -z "$mailpit_url" ]; then
  echo "supabase status -o env is missing API_URL, ANON_KEY or MAILPIT_URL"
  exit 1
fi
{
  echo "NEXT_PUBLIC_SUPABASE_URL=$api_url"
  echo "NEXT_PUBLIC_SUPABASE_ANON_KEY=$anon_key"
  echo "SUPABASE_MAILPIT_URL=$mailpit_url"
} >> "$GITHUB_ENV"
