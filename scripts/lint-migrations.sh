#!/usr/bin/env bash
# Lints the given migration files with squawk (.squawk.toml) and checks their ignore comments: each
# one must name the release that stopped using the old shape, and a file-wide ignore is refused
# because it would also hide later statements. The rules are in AGENTS.md, "Migration rules
# (backward compatibility)". Exit 1 when either check fails.
# Usage: scripts/lint-migrations.sh <file>... (absolute paths, or relative to the repository root)
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "Usage: lint-migrations.sh <file>..." >&2
  exit 2
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."

for file in "$@"; do
  if [ ! -r "$file" ]; then
    echo "lint-migrations: cannot read $file" >&2
    exit 2
  fi
done

failed=0

if ! awk '
  /squawk-ignore-file/ {
    printf "%s:%d: squawk-ignore-file is not allowed, it hides later statements\n", FILENAME, FNR
    bad = 1
    next
  }
  /squawk-ignore/ && !/v[0-9]+\.[0-9]+\.[0-9]+/ {
    printf "%s:%d: this ignore comment names no release\n", FILENAME, FNR
    bad = 1
  }
  END { exit bad }
' "$@" >&2; then
  echo "Expected form, on the line above the statement:" >&2
  echo "  -- squawk-ignore ban-drop-column -- unused since v0.3.0" >&2
  failed=1
fi

if ! yarn squawk "$@"; then
  failed=1
fi

if [ "$failed" -ne 0 ]; then
  echo "Migration lint failed. See \"Migration rules (backward compatibility)\" in AGENTS.md." >&2
fi
exit "$failed"
