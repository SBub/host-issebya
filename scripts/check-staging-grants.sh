#!/usr/bin/env bash
# First step of the staging-e2e job (.github/workflows/staging-e2e.yml): can the service role use the
# staging Data API? A project created without Supabase's classic default grants answers "permission
# denied" to everything, and the browser tests then fail without naming the cause.
#
# Two read-only calls: one row of public.tenant and the RPC public.outbox_due(). Prints no key, no URL
# and no row.
#
# Environment: STAGING_SUPABASE_URL, STAGING_SUPABASE_SERVICE_ROLE_KEY.
set -euo pipefail

: "${STAGING_SUPABASE_URL:?}" "${STAGING_SUPABASE_SERVICE_ROLE_KEY:?}"

fail() {
  echo "::error::$1"
  exit 1
}

# A new secret key (sb_secret_) goes in `apikey` only. A legacy service role key is a JWT and is also the
# bearer token.
headers="apikey: $STAGING_SUPABASE_SERVICE_ROLE_KEY"
if [[ "$STAGING_SUPABASE_SERVICE_ROLE_KEY" == eyJ* ]]; then
  headers="$headers"$'\n'"Authorization: Bearer $STAGING_SUPABASE_SERVICE_ROLE_KEY"
fi

check() {
  local name="$1" path="$2" response status body code message
  # The headers come from stdin, so the key is not in the process list.
  response="$(curl -s --max-time 20 --retry 3 -H @- -w '\n%{http_code}' \
    "${STAGING_SUPABASE_URL%/}/rest/v1/$path" <<< "$headers")" ||
    fail "Staging grants check: no answer from the Data API for $name (curl exit code $?)."
  status="${response##*$'\n'}"
  body="${response%$'\n'*}"
  if [ "$status" = "200" ]; then
    return
  fi
  # A retried call leaves the bodies of all its answers here: the last one counts.
  code="$(jq -rs 'last | .code? // ""' <<< "$body" 2>/dev/null || true)"
  message="$(jq -rs 'last | .message? // "" | gsub("\\s+"; " ")' <<< "$body" 2>/dev/null || true)"
  if [ "$code" = "42501" ]; then
    echo "$name: $message"
    fail 'Staging grants missing: the service role cannot read public.tenant. See docs/staging.md, "Default grants".'
  fi
  fail "Staging grants check: $name answered $status: ${message:-no message}"
}

check "public.tenant" "tenant?select=id&limit=1"
check "public.outbox_due()" "rpc/outbox_due"
echo "Staging grants: ok"
