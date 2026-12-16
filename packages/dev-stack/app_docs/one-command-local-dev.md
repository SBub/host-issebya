# One-Command Local Dev

**Specifications:**

- specs/issue-47-adw-b053dc68-sdlc_planner-one-command-local-dev.md
- specs/issue-84-adw-ce1809ae-sdlc_planner-bundle-review-followup-fixes.md

## Overview

Root `yarn dev` starts the whole multi-tenant app locally: it checks the setup first, brings up
local Supabase, then runs web, the agent and the Inngest Dev Server in one prefixed log stream.
It exists so a new machine or worktree needs one command, and so a misconfiguration fails early
with the file or variable to fix instead of failing deep inside a service.

## How it works

- `packages/dev-stack/src/main.ts`: entry point. Runs the static preflight, then Supabase
  `status`, `start` only if it is not running, then checks that the running stack's JWKS
  publishes the agent key's `kid`, and only then `migration up --local` for pending migrations
  (never a reset), so nothing is applied to a stack started with another key; then it starts the
  services. The order comes from `supabaseSteps(alreadyRunning)` in `src/preflight.ts`. Supabase
  is never stopped on exit.
- `packages/dev-stack/src/preflight.ts`: pure checks (env files and required variables, signing
  keys file, agent JWK `kid` against the file, running-stack `kid`, busy ports). Messages name
  files and variables only, never a value, key or kid.
- When `migration up --local` fails, `main.ts` logs `MIGRATION_FAILED_HINT` (`src/preflight.ts`).
  It warns first that the local database is shared with ADW runs (worktrees under `trees/`) and
  that a migration from an unmerged branch an ADW run applied is a typical cause: check that no
  ADW run is active before `yarn supabase db reset`, because a reset wipes the database that run
  is using. The hint names commands only; `yarn dev` never runs the reset itself.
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

## Running services separately

When a test step needs to stop one service alone (for example only Inngest), skip `yarn dev` and,
after `yarn supabase start`, run each in its own terminal:

- `yarn dev:web` (needs `INNGEST_DEV=1` in `apps/web/.env.development`)
- `yarn dev:agent`
- `yarn dev:inngest` (Inngest Dev Server, http://localhost:8288)

Ctrl+C in one terminal stops only that service. These commands skip the preflight and the
migrations. `yarn dev` still stops everything when one service exits.

## Configuration

Required variables: `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` for web;
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_AGENT_JWT_PRIVATE_JWK`
and `OPENROUTER_API_KEY` for the agent. Ports 3011, 3005 and 8288 must be free. If the running
Supabase was started with a different signing key, run `yarn supabase stop && yarn supabase start`.

## Testing

`yarn workspace dev-stack test` runs the unit tests for the preflight checks and the prefixer,
including `MIGRATION_FAILED_HINT` and the step order of `supabaseSteps`.

## Notes

- ADW never runs `yarn dev`, `yarn dev:web`, `yarn dev:agent` or `yarn dev:inngest` (see
  `.adw/project.md`).
- `yarn dev:whatsapp` remains the opt-in for the webhook gateway and ngrok tunnel.
- To add a service (iCal sync worker, Stripe CLI forwarding), add one `SERVICES` entry.
