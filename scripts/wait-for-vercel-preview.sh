#!/usr/bin/env bash
# Waits until Vercel has built the preview of a commit, then prints the preview's URL and writes it
# to GITHUB_OUTPUT as `url`. Used by .github/workflows/staging-e2e.yml.
#
# It polls the commit statuses: Vercel creates no GitHub deployments for this repository. A status
# links to the Vercel dashboard, not to the preview, so the URL is the branch URL
# https://<project>-git-<branch>-<scope>.vercel.app. That also covers a commit Vercel skipped as "not
# affected": it has no deployment of its own, but the branch URL serves the same code.
#
# Environment: GITHUB_REPOSITORY, GH_TOKEN, HEAD_SHA, HEAD_BRANCH, VERCEL_PROJECT, GITHUB_OUTPUT, and
# optionally WAIT_TIMEOUT_SECONDS (900) and WAIT_INTERVAL_SECONDS (15).
set -euo pipefail

: "${GITHUB_REPOSITORY:?}" "${HEAD_SHA:?}" "${HEAD_BRANCH:?}" "${VERCEL_PROJECT:?}" "${GITHUB_OUTPUT:?}"
timeout="${WAIT_TIMEOUT_SECONDS:-900}"
interval="${WAIT_INTERVAL_SECONDS:-15}"

fail() {
  echo "::error::$1"
  exit 1
}

last="no Vercel status yet"
SECONDS=0
while true; do
  # A failing call is retried until the timeout, like a status that is not there yet.
  if response="$(gh api "repos/$GITHUB_REPOSITORY/commits/$HEAD_SHA/status?per_page=100")"; then
    # The context is "Vercel <dash> <project>".
    status="$(jq -c --arg project "$VERCEL_PROJECT" \
      'first(.statuses[] | select((.context | startswith("Vercel")) and (.context | endswith(" " + $project)))) // empty' \
      <<< "$response")"
    if [ -n "$status" ]; then
      state="$(jq -r '.state' <<< "$status")"
      description="$(jq -r '.description // ""' <<< "$status")"
      target="$(jq -r '.target_url // ""' <<< "$status")"
      last="$state ($description)"
      case "$state" in
        success) break ;;
        failure | error) fail "The Vercel preview of $VERCEL_PROJECT failed for $HEAD_SHA: $target" ;;
      esac
    fi
  else
    last="the GitHub API call failed"
  fi
  if [ "$SECONDS" -ge "$timeout" ]; then
    fail "No Vercel preview of $VERCEL_PROJECT for $HEAD_SHA after $timeout seconds. Last state: $last."
  fi
  sleep "$interval"
done

if [ "$description" = "Canceled by Ignored Build Step" ]; then
  fail "No preview was built for this commit ($HEAD_SHA): scripts/vercel-ignore.sh skipped it."
fi

if [[ ! "$target" =~ ^https://vercel\.com/([A-Za-z0-9_-]+)/([A-Za-z0-9._-]+)/[A-Za-z0-9_-]+$ ]]; then
  fail "Unexpected target_url in the Vercel status of $HEAD_SHA: $target"
fi
scope="${BASH_REMATCH[1]}"
project="${BASH_REMATCH[2]}"

branch="$(printf '%s' "$HEAD_BRANCH" | LC_ALL=C tr '[:upper:]' '[:lower:]' | LC_ALL=C tr -cs 'a-z0-9' '-')"
branch="${branch#-}"
branch="${branch%-}"
label="$project-git-$branch-$scope"
if [ "${#label}" -gt 63 ]; then
  fail "The preview host name $label is longer than 63 characters. Vercel shortens it in a way this script cannot derive: use a shorter branch name."
fi

url="https://$label.vercel.app"
echo "Preview: $url"
echo "url=$url" >> "$GITHUB_OUTPUT"
