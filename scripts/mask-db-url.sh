#!/usr/bin/env bash
# Masks the parts of the production database URL in a GitHub Actions log. GitHub masks the whole
# secret but not its parts, and a connection error can print the host or the user. Reads
# SUPABASE_DB_URL from the environment; used by .github/workflows/migrations.yml.
set -euo pipefail
if [ -z "${SUPABASE_DB_URL:-}" ]; then
  echo "::error::The SUPABASE_DB_URL secret is empty (pull requests from forks never receive it)."
  exit 1
fi
rest="${SUPABASE_DB_URL#*://}"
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
