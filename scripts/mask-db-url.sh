#!/usr/bin/env bash
# Masks the parts of a hosted database URL in a GitHub Actions log. GitHub masks the whole secret but
# not its parts, and a connection error can print the host or the user.
#
# Usage: mask-db-url.sh [VARIABLE]
# VARIABLE names the environment variable that holds the URL: SUPABASE_DB_URL (the default, used by
# .github/workflows/migrations.yml) or STAGING_SUPABASE_DB_URL (.github/workflows/staging-e2e.yml).
set -euo pipefail
name="${1:-SUPABASE_DB_URL}"
case "$name" in
  SUPABASE_DB_URL | STAGING_SUPABASE_DB_URL) ;;
  *)
    echo "::error::mask-db-url.sh: unknown variable name, use SUPABASE_DB_URL or STAGING_SUPABASE_DB_URL."
    exit 1
    ;;
esac
url="${!name:-}"
if [ -z "$url" ]; then
  echo "::error::The $name secret is empty (pull requests from forks never receive it)."
  exit 1
fi
rest="${url#*://}"
credentials="${rest%@*}"
address="${rest##*@}"
user="${credentials%%:*}"
password="${credentials#*:}"
decoded="$(printf '%b' "${password//%/\\x}")"
for value in "$password" "$decoded" "$user" "${user#*.}" "${address%%[:/?]*}"; do
  if [ -n "$value" ]; then
    # The runner decodes %25 in command values, so a literal % must be escaped.
    echo "::add-mask::${value//%/%25}"
  fi
done
