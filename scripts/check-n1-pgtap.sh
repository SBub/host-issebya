#!/usr/bin/env bash
# Decides whether main's pgTAP tests pass on the pull request's schema (job old-code-new-schema).
#
# Usage: check-n1-pgtap.sh <tap file> <exit status of supabase test db> <known checks file>
# The TAP file is the stdout of `supabase test db --debug`.
#
# A failing assertion is only a warning when its description is in the known checks file or starts
# with [schema]: it checks the schema's exact shape, not what old code needs. Every other failure
# fails the script, and so does output that does not prove that every test ran.
set -euo pipefail

usage() {
  echo "$1" >&2
  echo "Usage: $0 <tap file> <exit status> <known checks file>" >&2
  exit 2
}

[ "$#" -eq 3 ] || usage "Expected 3 arguments, got $#."
[ -f "$1" ] || usage "No such file: $1"
case "$2" in
  '' | *[!0-9]*) usage "The exit status must be a number: '$2'" ;;
esac
[ -f "$3" ] || usage "No such file: $3"

# POSIX awk only: it runs with macOS awk and with mawk on the runner.
LC_ALL=C awk -v status="$2" '
  function esc(s) {
    gsub(/%/, "%25", s)
    gsub(/\r/, "%0D", s)
    return s
  }
  function bad(s) {
    print "::error::" esc(s)
    failed = 1
  }

  phase == "known" && (/^#/ || /^[ \t\r]*$/) { next }
  phase == "known" {
    at = index($0, " -- ")
    d = substr($0, 1, at - 1)
    why = substr($0, at + 4)
    gsub(/^[ \t]+|[ \t\r]+$/, "", why)
    if (at == 0 || d ~ /^[ \t]*$/ || why == "")
      bad("Known checks file, line " FNR ": expected <description> -- <reason>")
    else if (d in reason)
      bad("Known checks file, line " FNR ": duplicate description: " d)
    else {
      reason[d] = why
      known[++listed] = d
    }
    next
  }

  /^[^ #].*\.sql \.\./ {
    file = $1
    sub(/.*\//, "", file)
  }
  /^(not )?ok [0-9]+/ {
    count++
    failing = /^not /
    d = $0
    sub(/^(not )?ok [0-9]+( - )?/, "", d)
    seen[d] = 1
    if (!failing || d ~ / # (TODO|SKIP)( |$)/) next
    failures++
    broke[d] = 1
    if (d in reason) {
      excused++
      print "::warning::" esc(file ": " d " (" reason[d] ")")
    } else if (index(d, "[schema]") == 1) {
      excused++
      print "::warning::" esc(file ": " d " (schema-shape check, not a check of what old code needs)")
    } else bad(file ": " d)
    next
  }
  /^Dubious/ {
    unfinished = 1
    aborted = aborted (aborted == "" ? "" : ", ") file
  }
  /^ *(Non-zero (exit|wait) status|Parse errors:)/ { unfinished = 1 }
  /^Files=[0-9]+, Tests=[0-9]+/ {
    summary = 1
    total = $2
    sub(/^Tests=/, "", total)
    total += 0
  }

  END {
    for (i = 1; i <= listed; i++) {
      d = known[i]
      if (d in broke) continue
      print "::notice::" esc("Known schema check " \
        ((d in seen) ? "passes now" : "is no longer in the tests of main") \
        ", its line can be removed: " d)
    }
    if (unfinished)
      bad("A test file did not finish" (aborted == "" ? "" : ": " aborted) ". See the pgTAP output.")
    if (!summary) bad("The pgTAP output has no Files=N, Tests=M summary, so it is not complete.")
    else if (total == 0) bad("No pgTAP test ran.")
    else if (total != count)
      bad("pg_prove counted " total " tests, but the output has " (count + 0) " assertions.")
    if (status != 0 && !failures)
      bad("The test run ended with status " status " but no failing assertion was found.")
    printf "%d assertions, %d failed: %d known schema checks, %d unexpected.\n", \
      count, failures, excused, failures - excused
    exit failed
  }
' phase=known "$3" phase=tap "$1"
