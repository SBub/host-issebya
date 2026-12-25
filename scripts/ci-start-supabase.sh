#!/usr/bin/env bash
# CI RUNNER ONLY (.github/workflows/ci.yml, jobs `db` and `old-code-new-schema`). Never run it on a
# developer machine: it changes kernel settings with sudo, and `supabase stop --no-backup` deletes
# the local database.
#
# Starts the local Supabase of the current directory, on the runner's own Docker, never a hosted
# project. The job failed here when a port in 54530-54539 was already in use: the range is inside
# Linux's ephemeral ports, so an outgoing connection can take one. Reserving it prevents that. The
# retry covers the registry's rate limit (429) and any other failed start. The excluded services are
# not used by db reset, pgTAP or the integration tests, so their images are not pulled.
set -e

sudo sysctl -w net.ipv4.ip_local_reserved_ports=54530-54539
excluded=studio,postgres-meta,imgproxy,edge-runtime,logflare,vector,supavisor
echo "Services not started: $excluded"
for attempt in 1 2 3; do
  echo "supabase start, attempt $attempt of 3"
  if supabase start -x "$excluded"; then
    exit 0
  fi
  if [ "$attempt" -lt 3 ]; then
    wait_seconds=$((attempt * 40 - 20)) # 20 s, then 60 s
    echo "::warning::supabase start failed (attempt $attempt of 3), retrying in ${wait_seconds}s"
    supabase stop --no-backup || true
    sleep "$wait_seconds"
  fi
done
echo "::error::supabase start failed after 3 attempts"
exit 1
