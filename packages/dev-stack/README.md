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
2. Local Supabase, in this order: `yarn supabase status`, `yarn supabase start` if it is not
   running, then the running stack's JWKS must publish the agent key's `kid` (otherwise it was
   started with a different signing key: `yarn supabase stop && yarn supabase start`), and only
   then `yarn supabase migration up --local` (pending migrations only, never a reset). Nothing is
   applied to a stack started with another key.

   When a migration fails, the hint warns first: the local database is shared with ADW runs
   (worktrees under `trees/`), and a migration from an unmerged branch an ADW run applied is a
   typical cause. Check that no ADW run is active before `yarn supabase db reset`, because a reset
   wipes the database that run is using. `yarn dev` never runs the reset itself.

3. Services, in one log stream with a colored prefix each:

   | name    | port | what                                                            |
   | ------- | ---- | --------------------------------------------------------------- |
   | web     | 3011 | `apps/web` (`next dev`, `INNGEST_DEV=1`), http://localhost:3011 |
   | agent   | 3005 | `apps/guest-communication-agent` (`next dev`, `INNGEST_DEV=1`)  |
   | inngest | 8288 | Inngest Dev Server, http://localhost:8288                       |

Ctrl+C stops every process `yarn dev` started; Supabase keeps running (`yarn supabase stop`). If
one service exits on its own, the others are stopped too.

## Running services separately

When a test step needs to stop one service alone (for example only Inngest), skip `yarn dev` and,
after `yarn supabase start`, run each in its own terminal:

- `yarn dev:web` (needs `INNGEST_DEV=1` in `apps/web/.env.development`, see its `.env.example`)
- `yarn dev:agent`
- `yarn dev:inngest` (Inngest Dev Server, http://localhost:8288)

Ctrl+C in one terminal stops only that service. These commands skip the preflight and the
migrations; `yarn dev` still stops everything when one service exits.

## Adding a service

Add one entry to `SERVICES` in `src/services.ts` (and its `EnvFileSpec` in `ENV_FILES` if it has
its own env file). Nothing else needs to change.

## Tests

`yarn workspace dev-stack test` runs the unit tests of the preflight checks and the log line
prefixer. They also cover the migration lint scripts in `scripts/` and `.squawk.toml`
(`src/migration-lint.unit.test.ts`), and the filter of the `old-code-new-schema` job,
`scripts/check-n1-pgtap.sh` (`src/n1-pgtap.unit.test.ts`).
