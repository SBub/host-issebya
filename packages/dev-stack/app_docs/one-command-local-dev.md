# One-Command Local Dev

**Specifications:**

- specs/issue-47-adw-b053dc68-sdlc_planner-one-command-local-dev.md

## Overview

Root `yarn dev` starts the whole multi-tenant app locally: it checks the setup first, brings up
local Supabase, then runs web, the agent and the Inngest Dev Server in one prefixed log stream.
It exists so a new machine or worktree needs one command, and so a misconfiguration fails early
with the file or variable to fix instead of failing deep inside a service.

## How it works

- `packages/dev-stack/src/main.ts`: entry point. Runs the static preflight, then Supabase
  (`status`, `start` only if it is not running, `migration up --local` for pending migrations,
  never a reset), then checks the running stack's JWKS publishes the agent key's `kid`, then
  starts the services. Supabase is never stopped on exit.
- `packages/dev-stack/src/preflight.ts`: pure checks (env files and required variables, signing
  keys file, agent JWK `kid` against the file, running-stack `kid`, busy ports). Messages name
  files and variables only, never a value, key or kid.
- `packages/dev-stack/src/services.ts`: `SERVICES` (web 3011, agent 3005, inngest 8288), `ENV_FILES`
  and the signing key and JWKS constants. The single place to add a service.
- `packages/dev-stack/src/supervisor.ts`: spawns the services, pipes output with colored prefixes,
  stops all on Ctrl+C, and stops the rest when one exits on its own.
- `packages/dev-stack/src/prefix.ts`: log line prefixer.

## How to Use

1. Have `apps/web/.env.development`, `apps/guest-communication-agent/.env.development` and
   `supabase/signing_keys.json` in place, and Docker running.
2. Run `yarn dev` from the repo root.
3. Open http://localhost:3011 (web) and http://localhost:8288 (Inngest).
4. Ctrl+C stops the services; `yarn supabase stop` stops Supabase.

## Configuration

Required variables: `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` for web;
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_AGENT_JWT_PRIVATE_JWK`
and `OPENROUTER_API_KEY` for the agent. Ports 3011, 3005 and 8288 must be free. If the running
Supabase was started with a different signing key, run `yarn supabase stop && yarn supabase start`.

## Testing

`yarn workspace dev-stack test` runs the unit tests for the preflight checks and the prefixer.

## Notes

- ADW never runs `yarn dev` (see `.adw/project.md`).
- `yarn dev:whatsapp` remains the opt-in for the webhook gateway and ngrok tunnel.
- To add a service (iCal sync worker, Stripe CLI forwarding), add one `SERVICES` entry.
