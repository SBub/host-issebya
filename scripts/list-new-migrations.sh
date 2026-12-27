#!/usr/bin/env bash
# Prints the migration files added since the merge base of <base> and HEAD, sorted, one per line,
# relative to the root of the current git repository. Untracked files count, so it also works before
# a commit. An unknown base is an error, never an empty list: an empty list would let both CI jobs
# that use this script pass without checking anything.
# Usage: scripts/list-new-migrations.sh <base>
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "Usage: list-new-migrations.sh <base commit or branch>" >&2
  exit 2
fi

root="$(git rev-parse --show-toplevel)"
cd "$root"

if ! merge_base="$(git merge-base "$1" HEAD)"; then
  echo "list-new-migrations: no common commit between '$1' and HEAD. Fetch the base first." >&2
  exit 2
fi

pathspec=':(glob)supabase/migrations/*.sql'
added="$(git diff --name-only --no-renames --diff-filter=A "$merge_base" -- "$pathspec")"
untracked="$(git ls-files --others --exclude-standard -- "$pathspec")"

printf '%s\n%s\n' "$added" "$untracked" | sed '/^$/d' | LC_ALL=C sort -u
