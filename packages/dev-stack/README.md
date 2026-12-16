# dev-stack

Root `yarn dev`: one command to run the whole multi-tenant app locally.

## What `yarn dev` does

1. Preflight, before anything starts. Each failure prints the file or variable name (never a
   value) with a fix, and exits non-zero:
   - `apps/web/.env.development` and `apps/guest-communication-agent/.env.development` exist and
     hold their required variables (`OPENROUTER_API_KEY` included).
   - `supabase/signing_keys.json` exists and holds at least one key.
   - `SUPABASE_AGENT_JWT_PRIVATE_JWK` is a JWK with a `kid` that matches a key in
     `supabase/signing_keys.json`.
   - ports 3011, 3005 and 8288 are free (otherwise another `yarn dev` is probably running).
2. Local Supabase: `yarn supabase status`, `yarn supabase start` if it is not running, then
   `yarn supabase migration up --local` (pending migrations only, never a reset). Then the
   running stack's JWKS must publish the agent key's `kid`; otherwise it was started with a
   different signing key (`yarn supabase stop && yarn supabase start`).
3. Services, in one log stream with a colored prefix each:

   | name    | port | what                                                            |
   | ------- | ---- | --------------------------------------------------------------- |
   | web     | 3011 | `apps/web` (`next dev`, `INNGEST_DEV=1`), http://localhost:3011 |
   | agent   | 3005 | `apps/guest-communication-agent` (`next dev`, `INNGEST_DEV=1`)  |
   | inngest | 8288 | Inngest Dev Server, http://localhost:8288                       |

Ctrl+C stops every process `yarn dev` started; Supabase keeps running (`yarn supabase stop`). If
one service exits on its own, the others are stopped too.

## Adding a service

Add one entry to `SERVICES` in `src/services.ts` (and its `EnvFileSpec` in `ENV_FILES` if it has
its own env file). Nothing else needs to change.

## Tests

`yarn workspace dev-stack test` runs the unit tests of the preflight checks and the log line
prefixer.
