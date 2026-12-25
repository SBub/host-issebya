#!/usr/bin/env bash
# Lints only the migrations added since <base> (default: origin/develop); applied migrations are
# never edited, so older files are not checked. `yarn lint:migrations` and the CI job
# `migration-lint` both run this.
# Usage: scripts/lint-new-migrations.sh [base]
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

list="$(bash scripts/list-new-migrations.sh "${1:-origin/develop}")"
if [ -z "$list" ]; then
  echo "No new migrations."
  exit 0
fi

files=()
while IFS= read -r file; do
  files+=("$file")
done <<<"$list"

echo "Linting new migrations:"
printf '  %s\n' "${files[@]}"
bash scripts/lint-migrations.sh "${files[@]}"
