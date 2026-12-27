#!/usr/bin/env bash
# CI RUNNER ONLY (.github/actions/supabase-start). Loads or saves the Docker images of the local
# Supabase, so CI does not download them on every run.
#
#   ci-supabase-image-cache.sh load <archive>   load the images, then delete the archive
#   ci-supabase-image-cache.sh save <archive>   save the images of the running Supabase containers
#
# The cache only saves time: when loading or saving fails this prints a warning and exits 0, and
# `supabase start` downloads what is missing. Step outputs: `loaded` and `seconds`, or `saved`.
set -euo pipefail

mode="${1:?usage: ci-supabase-image-cache.sh load|save <archive>}"
archive="${2:?usage: ci-supabase-image-cache.sh load|save <archive>}"
output="${GITHUB_OUTPUT:-/dev/null}"

case "$mode" in
  load)
    SECONDS=0
    if docker load --quiet --input "$archive"; then
      echo "loaded=true" >> "$output"
    else
      echo "::warning::docker load of the cached Supabase images failed; supabase start downloads them"
    fi
    echo "seconds=$SECONDS" >> "$output"
    rm -f "$archive"
    ;;
  save)
    images="$(docker ps --filter label=com.supabase.cli.project --format '{{.Image}}' | sort -u)"
    if [ -z "$images" ]; then
      echo "::warning::no running Supabase containers found; the images are not cached"
      exit 0
    fi
    printf 'Images to cache:\n%s\n' "$images"
    mkdir -p "$(dirname "$archive")"
    # Word splitting is intended: one argument per image name.
    # shellcheck disable=SC2086
    if docker save --output "$archive" $images; then
      echo "saved=true" >> "$output"
    else
      echo "::warning::docker save failed; the images are not cached"
      rm -f "$archive"
    fi
    ;;
  *)
    echo "unknown mode: $mode" >&2
    exit 2
    ;;
esac
