#!/usr/bin/env bash
# Profile rule: no em-dash (U+2014) in any tracked file. Scans only files git
# tracks, so build output (.next/) and node_modules/ never count. Exit 1 on any
# match.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2
LC_ALL=C git grep -n -I $'\xe2\x80\x94' -- .
status=$?
if [ "$status" -eq 0 ]; then
  echo "Em-dash (U+2014) found in the tracked files above; replace each with a hyphen or rephrase." >&2
  exit 1
fi
if [ "$status" -eq 1 ]; then
  exit 0
fi
echo "check-no-em-dash: git grep failed (exit $status)." >&2
exit "$status"
