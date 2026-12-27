#!/usr/bin/env bash
# Says whether the secrets of .github/workflows/staging-e2e.yml are set. Missing ones are not an
# error: one notice names them, `ready=false` goes to GITHUB_OUTPUT and the job's later steps skip.
#
# Never receives a secret. For each name below the workflow passes HAS_<NAME>, "true" or "false".
set -euo pipefail

SECRETS=(
  STAGING_SUPABASE_DB_URL
  STAGING_SUPABASE_URL
  STAGING_SUPABASE_ANON_KEY
  STAGING_SUPABASE_SERVICE_ROLE_KEY
  VERCEL_AUTOMATION_BYPASS_SECRET
)

missing=""
for name in "${SECRETS[@]}"; do
  flag="HAS_$name"
  case "${!flag:-}" in
    true) ;;
    false) missing="${missing:+$missing, }$name" ;;
    *)
      # A line forgotten in the workflow must not turn into a silent skip.
      echo "::error::$flag must be true or false. Pass it in the workflow step."
      exit 1
      ;;
  esac
done

if [ -n "$missing" ]; then
  echo "::notice title=Staging e2e skipped::Missing secret: $missing. See docs/staging.md."
  echo "ready=false" >> "$GITHUB_OUTPUT"
else
  echo "ready=true" >> "$GITHUB_OUTPUT"
fi
