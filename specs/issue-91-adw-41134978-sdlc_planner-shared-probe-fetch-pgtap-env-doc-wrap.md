# Chore: Nits from the #79/#85/#87 review: shared probeFetch, pgTAP dblink host from the environment, doc line width

## Metadata

issue_number: `91`
adw_id: `41134978`
issue_json: `{"number":91,"title":"Nits from #79/#85/#87 review: shared probeFetch, pgTAP container name, doc line width","body":"Nits from the code review of PRs #88 (#79), #89 (#85) and #90 (#87). All small.\n\n- `probeFetch`and its unit tests exist twice:`apps/web/tests/integration/local-supabase.ts`and`apps/guest-communication-agent/tests/tenant-agent/probe-fetch.ts`. Move it to one shared test helper (for example a small workspace package or a shared test-utils folder) so the two copies cannot drift.\n- `supabase/tests/stripe_event_concurrent.test.sql`(around lines 580-608) hard-codes the container name`supabase_db_host-issebya`and the password`postgres`. Read them from the environment with those values as defaults, so the test also works on CI runners or a renamed project.\n- `supabase/app_docs/plan-limits-cost-tracking.md`lines 35, 102, 187 and 198 are over 100 characters. Wrap them.\n\nAcceptance:`yarn test`, pgTAP and lint pass. No em-dashes. No edits to applied migrations.\n"}`

## Chore Description

Three small follow-ups from code review:

1. **One shared `probeFetch`.** The retrying health-probe `fetch` wrapper and its unit tests exist
   twice, byte-for-byte the same in logic:
   - `apps/web/tests/integration/local-supabase.ts` (inline `probeFetch` plus private
     `PROBE_ATTEMPTS` / `PROBE_TIMEOUT_MS` / `PROBE_RETRY_DELAY_MS`), tested in the `probeFetch`
     `describe` of `apps/web/tests/integration/local-supabase.unit.test.ts`;
   - `apps/guest-communication-agent/tests/tenant-agent/probe-fetch.ts` (exports `probeFetch`,
     `PROBE_ATTEMPTS`, `PROBE_TIMEOUT_MS`), tested by `probe-fetch.unit.test.ts` next to it, and
     imported by `tests/tenant-agent/local-stack.ts` and `tests/outbox/local-service-stack.ts`.

   Move it into a new private workspace package `packages/test-utils` (name `test-utils`), modelled
   on `packages/pricing` (no build step: `main`/`types` point at `src/index.ts`, consumers import the
   TypeScript source) and `packages/dev-stack` (own `vitest.config.ts`, `typecheck` + `test`
   scripts). Both apps take it as a `devDependency` (`workspace:*`) and import
   `import { probeFetch } from "test-utils"`. The two duplicate copies and the duplicated tests are
   deleted; one test file in the package covers the union of both (the five behaviour tests plus the
   "defaults to at least 3 attempts and 5000 ms" test the agent copy had). Only test code imports
   it, never app `src/`, so no `transpilePackages` change is needed.

2. **pgTAP dblink connection from the environment.** `supabase/tests/stripe_event_concurrent.test.sql`
   (the issue's "lines 580-608" are actually lines 37-65 of the current 190-line file) hard-codes
   `host=supabase_db_host-issebya ... password=postgres` in three `dblink_connect` calls. The same
   literal string is in `outbox_claim_concurrent.test.sql` (3 calls) and
   `reserve_reply_concurrent.test.sql` (3 calls), which have the identical problem on a renamed
   project, so all three files get the same fix (otherwise `supabase test db` still breaks on a
   renamed project, which is the point of the nit).

   How the environment reaches the SQL (verified during planning, not assumed): `supabase test db`
   runs each file through `psql` 16.1 inside the `public.ecr.aws/supabase/pg_prove:3.36` container,
   and the CLI sets `PGHOST=db` (the db container's network alias), `PGPORT=5432`,
   `PGUSER=postgres`, `PGDATABASE=postgres` and `PGPASSWORD` there. Host env vars are NOT forwarded
   into that container, so the only environment the test can read is those `PG*` variables. psql's
   `\getenv` (psql 15+) reads them into psql variables, and `\if :{?var}` supplies the defaults when a
   variable is unset. A throwaway probe file run with `yarn supabase test db <file>` confirmed that
   a `dblink_connect` built from `PGHOST`/`PGPASSWORD` (`host=db`) connects, and that the same file
   with both variables unset falls back to `supabase_db_host-issebya`/`postgres` and also connects.

   Each file gets this block right after its header comment, before `begin;`:

   ```sql
   -- The dblink connection string, from the environment `supabase test db` gives pg_prove (PGHOST,
   -- PGPORT, PGPASSWORD), defaulting to this project's local db container and the local-only
   -- Supabase CLI password.
   \getenv dblink_host PGHOST
   \getenv dblink_port PGPORT
   \getenv dblink_password PGPASSWORD
   \if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
   \if :{?dblink_port} \else \set dblink_port 5432 \endif
   \if :{?dblink_password} \else \set dblink_password postgres \endif
   \set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password
   ```

   and every `dblink_connect(...)` second argument becomes `:'dblink_conn'`, for example
   `select extensions.dblink_connect('setup', :'dblink_conn');`. `user=postgres dbname=postgres`
   stay fixed (the role and database the tests need; `PGUSER`/`PGDATABASE` are the same today).
   The `\set dblink_conn` line may exceed 100 characters; SQL files are not checked by prettier, but
   keep it readable (it is one psql meta-command and must stay on one line).

3. **Doc line width.** `supabase/app_docs/plan-limits-cost-tracking.md` lines 35 (101 chars),
   102 (128), 187 (155) and 198 (118) exceed the repo's 100-character `printWidth`. Wrap them
   without changing meaning. Prettier's markdown `proseWrap` is the default `preserve`, so manual
   wraps survive `yarn prettier --write`.

No migration is touched. No em-dashes anywhere.

## Relevant Files

Use these files to resolve the chore:

- `README.md` - root overview; its workspace list (lines 24-26 name `packages/dev-stack` and
  `packages/pricing`) gets a `packages/test-utils` line.
- `AGENTS.md` - repo conventions: the four-file docs pattern every workspace follows (README,
  AGENTS, CLAUDE = `@AGENTS.md`), yarn only, keep `.adw/project.md` in step.
- `.adw/project.md` - Workspaces table gets a `test-utils` row (keep it in step per root `AGENTS.md`).
- `docs/conditional-docs.md` - documentation index: add a `## packages/test-utils` section (after
  `## packages/pricing`, before `## Cross-cutting constraints`).
- `package.json` - root workspaces (`packages/*` already covers the new package).
- `turbo.json` - `test`/`typecheck` tasks pick the new package up automatically; no change.
- `knip.json` - add a `packages/test-utils` workspace entry (entry `src/**/*.unit.test.ts`, project
  `src/**/*.ts`), like `packages/dev-stack`.
- `lefthook.yml` - runs prettier, lint, typecheck, knip on commit and `yarn turbo run test` on push.
- `tsconfig.base.json` - the new package's tsconfig extends it (note `noUncheckedIndexedAccess`).
- `packages/pricing/package.json`, `packages/pricing/README.md`, `packages/pricing/AGENTS.md` -
  model for a source-only workspace package.
- `packages/dev-stack/package.json`, `packages/dev-stack/tsconfig.json`,
  `packages/dev-stack/vitest.config.ts` - model for a package with its own Vitest and node types.
- `apps/web/tests/integration/local-supabase.ts` - remove the inline `probeFetch` and its three
  constants; import `probeFetch` from `test-utils`.
- `apps/web/tests/integration/local-supabase.unit.test.ts` - remove the `probeFetch` `describe` and
  the `probeFetch` import; keep `skipOrFail` and `readOtp` tests.
- `apps/web/package.json` - add devDependency `test-utils`.
- `apps/web/AGENTS.md` - line 39 mentions `probeFetch`; say it comes from `test-utils`.
- `apps/web/app_docs/integration-test-fixture.md` - lines 91-94 name both copies; point at the one
  package.
- `apps/web/vitest.config.ts` - check only; no change expected (vite follows the workspace symlink
  to the TS source).
- `apps/guest-communication-agent/tests/tenant-agent/probe-fetch.ts` - delete.
- `apps/guest-communication-agent/tests/tenant-agent/probe-fetch.unit.test.ts` - delete (moved).
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts` - import from `test-utils`.
- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts` - import from `test-utils`.
- `apps/guest-communication-agent/package.json` - add devDependency `test-utils`.
- `apps/guest-communication-agent/AGENTS.md` - lines 26-28 name `tests/tenant-agent/probe-fetch.ts`;
  point at `test-utils`.
- `supabase/tests/stripe_event_concurrent.test.sql` - the nit; 3 `dblink_connect` calls (lines
  37-40, 58-65) and the LANDMINE header (lines 8-13).
- `supabase/tests/outbox_claim_concurrent.test.sql` - same literal in 3 calls (lines 18-21, 44-47,
  58-61) and the same LANDMINE header (lines 4-9).
- `supabase/tests/reserve_reply_concurrent.test.sql` - same literal in 3 calls (around lines 14-17,
  78-85); header refers to the outbox file's LANDMINE.
- `supabase/app_docs/plan-limits-cost-tracking.md` - the four long lines.
- `supabase/app_docs/tenant-core-schema.md` - per the conditional-docs index (pgTAP tests); read for
  context only.
- `apps/web/app_docs/host-billing.md` (line 148) and
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` (line 212) - mention the
  dblink concurrent tests; check, change only if they name the hard-coded host.

### New Files

- `packages/test-utils/package.json` - `name: "test-utils"`, `version: "0.1.0"`, `private: true`,
  `type: "module"`, `description`, `main`/`types` `./src/index.ts`, scripts `typecheck: "tsc --noEmit"`
  and `test: "vitest run"`, devDependencies `@types/node`, `typescript`, `vitest` at the same
  ranges as `packages/dev-stack/package.json`.
- `packages/test-utils/tsconfig.json` - like `packages/dev-stack/tsconfig.json`
  (extends base, `types: ["node"]`, `lib: ["ES2023"]`, include `src` and `vitest.config.ts`).
  `@types/node` supplies the global `fetch`, `Response`, `RequestInit`, `AbortSignal`, `DOMException`.
- `packages/test-utils/vitest.config.ts` - node environment, include `src/**/*.unit.test.ts`.
- `packages/test-utils/src/index.ts` - `export { PROBE_ATTEMPTS, PROBE_TIMEOUT_MS, probeFetch } from "./probe-fetch";`
- `packages/test-utils/src/probe-fetch.ts` - the agent copy moved verbatim (its exported constants,
  `ProbeOptions` type and comment), comment broadened to "Both apps' local stack probes ...".
- `packages/test-utils/src/probe-fetch.unit.test.ts` - the agent's test file moved, importing from
  `./probe-fetch` (it already has all five behaviour tests plus the defaults test).
- `packages/test-utils/README.md` - what it is (shared helpers for the apps' tests, never imported
  by app `src/`), no build step, usage `import { probeFetch } from "test-utils"`, who consumes it.
- `packages/test-utils/AGENTS.md` - rules: test-only code; a helper both apps' tests need lives here,
  never as a copy in an app; never import it from app `src/`; never call a bare short-timeout
  `fetch` in a stack probe.
- `packages/test-utils/CLAUDE.md` - exactly `@AGENTS.md`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the `packages/test-utils` workspace

- Create the New Files above (package.json, tsconfig.json, vitest.config.ts, src/index.ts,
  src/probe-fetch.ts, src/probe-fetch.unit.test.ts, README.md, AGENTS.md, CLAUDE.md).
- `git mv apps/guest-communication-agent/tests/tenant-agent/probe-fetch.ts packages/test-utils/src/probe-fetch.ts`
  and the same for `probe-fetch.unit.test.ts`, so history follows; then adjust the comment.
- Run `yarn install` (not `--immutable`: the new workspace changes `yarn.lock`).

### 2. Wire both apps to the package

- `yarn workspace web add -D test-utils@workspace:*` and
  `yarn workspace guest-communication-agent add -D test-utils@workspace:*` (matches how
  `pricing` is referenced as `workspace:*`). Commit the resulting `yarn.lock` change.
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts`: `import { probeFetch } from "test-utils";`
- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts`: same import.
- `apps/web/tests/integration/local-supabase.ts`: delete `PROBE_ATTEMPTS`, `PROBE_TIMEOUT_MS`,
  `PROBE_RETRY_DELAY_MS` and the `probeFetch` function with its comment; add
  `import { probeFetch } from "test-utils";`. `localSupabase()` keeps calling it unchanged.
- `apps/web/tests/integration/local-supabase.unit.test.ts`: drop `probeFetch` from the import and
  delete the whole `describe("probeFetch", ...)` block.
- `grep -rn "probe-fetch\|PROBE_" apps packages --include=*.ts` must show only `packages/test-utils`.

### 3. Register the package in tooling and docs

- `knip.json`: add `"packages/test-utils": { "entry": ["src/**/*.unit.test.ts"], "project": ["src/**/*.ts"] }`.
- `.adw/project.md` Workspaces table: add a row `test-utils | packages/test-utils | none (library) | - | - | - | no`
  and one bullet under the table: shared test helpers (`probeFetch`) for the apps' tests.
- Root `README.md`: add `- packages/test-utils: shared test helpers for the apps (the stack probe's
probeFetch).` next to the other packages.
- `docs/conditional-docs.md`: new `## packages/test-utils` section after `## packages/pricing` (with
  the `---` separators the file uses): `packages/test-utils/AGENTS.md` always for a change there,
  and `packages/test-utils/README.md` with conditions "When a test in `apps/web` or
  `apps/guest-communication-agent` needs a helper the other app's tests also use" and "When
  changing how an integration test probes the local stack (`probeFetch`)".
- `apps/web/AGENTS.md` line 39: `through probeFetch (test-utils, retries)`.
- `apps/guest-communication-agent/AGENTS.md` lines 26-28: replace
  `tests/tenant-agent/probe-fetch.ts` with `test-utils` (`packages/test-utils`).
- `apps/web/app_docs/integration-test-fixture.md` lines 91-94: "The stack probes in both apps go
  through `probeFetch` from `packages/test-utils` and retry, 3 attempts of 5 s each, ...". Keep
  lines at or under 100 characters.

### 4. Read the dblink connection from the environment in the three concurrent pgTAP files

- In `supabase/tests/stripe_event_concurrent.test.sql`, `supabase/tests/outbox_claim_concurrent.test.sql`
  and `supabase/tests/reserve_reply_concurrent.test.sql`, add the `\getenv` / `\if` / `\set dblink_conn`
  block from the Chore Description after the header comment and before `begin;`.
- Replace every `'host=supabase_db_host-issebya port=5432 dbname=postgres user=postgres password=postgres'`
  argument with `:'dblink_conn'` (9 calls in total: setup/holder/racer, setup/holder/claimer,
  setup/holder/claimer-or-racer). Collapse each call onto one line where it now fits, e.g.
  `select extensions.dblink_connect('holder', :'dblink_conn');`.
- Update the LANDMINE header in `stripe_event_concurrent.test.sql` and `outbox_claim_concurrent.test.sql`:
  it connects to the db container by the host `supabase test db` gives pg_prove in `PGHOST` (the
  container's network alias), with `PGPASSWORD`; when they are unset it defaults to
  `supabase_db_host-issebya` (from `project_id` in `supabase/config.toml`) and the local-only
  default password `postgres`. Keep "Local Docker only; no real data."
- `grep -rn "supabase_db_host-issebya\|password=postgres" supabase/tests` must show only the
  default `\set` lines and comments.
- Do not touch `supabase/migrations/`.

### 5. Wrap the long lines in `supabase/app_docs/plan-limits-cost-tracking.md`

- Line 35: rewrap the paragraph lines 31-38 so no line passes 100 characters (move "when" to the
  next line and reflow the following lines).
- Line 102: split the bullet so the signature stays in one inline code span but the line fits, e.g.
  ```
  - `sweep_stale_reservations(older_than interval default '2 hours', max_rows integer default
    500, only_tenant uuid default null)` returns `(released, charged)`. It settles ...
  ```
  (an inline code span may break at a space; it renders as one space) and reflow the rest of the
  bullet.
- Line 187: turn the long inline SQL into an indented fenced `sql` block inside list item 4, broken
  across lines:
  ```sql
  update public.tenant_quota set included = 2, used = 3
  where tenant_id = '<id>'
    and period_start = date_trunc('month', now() at time zone 'utc')::date;
  ```
  indented three spaces to stay in the numbered item, with the following "Send a guest message..."
  text still under item 4.
- Line 198: break after `supabase/tests/reservation_sweeper_ai_reply_only.test.sql` and continue the
  bullet on an indented line.
- Run `yarn prettier --write supabase/app_docs/plan-limits-cost-tracking.md` and confirm the lines
  still fit (prettier may reindent the code block).
- `awk 'length > 100 { print FILENAME ":" FNR }' supabase/app_docs/plan-limits-cost-tracking.md`
  prints nothing.

### 6. Run the Validation Commands

- Run every command below; all must pass with zero regressions.

## Test Coverage

- `packages/test-utils/src/probe-fetch.unit.test.ts` (Vitest `*.unit.test.ts`, run by
  `yarn turbo run test`): the moved union of both copies' tests (first ok response without retry,
  retry after a thrown fetch, retry after a non-ok response, throw after the last attempt, init
  passed through with an abort signal, defaults of at least 3 attempts and 5000 ms). It now guards
  the single implementation both apps use; the drift it prevents could not be caught before because
  each app tested only its own copy. This is a move, not new behaviour, so no test would fail
  "without this change" beyond the package itself not existing; the apps' existing integration
  tests (which skip or, under `REQUIRE_LOCAL_STACK=1`, fail when the probe misbehaves) prove the
  apps still resolve and use it.
- pgTAP (`supabase/tests/*.test.sql`): no new test. The three edited concurrent files ARE the test:
  if the `\getenv`/`\set` block or the `:'dblink_conn'` interpolation were wrong, `dblink_connect`
  fails and `yarn supabase test db` fails. Both branches (env set, env unset) were exercised with a
  throwaway probe file during planning; the env-unset branch cannot be exercised by the suite
  without changing how the CLI runs pg_prove, which is why it is not a permanent test.
- No test needed for the doc wrapping: it is documentation only; the `awk` line-length check in the
  Validation Commands proves it.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn install --immutable` - the lockfile matches the new workspace and the two new devDependencies.
- `yarn turbo run typecheck --filter=./packages/test-utils --filter=./apps/web --filter=./apps/guest-communication-agent` -
  the package and both apps typecheck against the shared helper.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint of the
  edited test files (the new package, like `pricing` and `dev-stack`, has no lint script).
- `yarn prettier --check .` - formatting of every new and edited TS, JSON and Markdown file.
- `yarn knip` - no unused file, export or dependency (the deleted copies, the new package and its
  consumers are all accounted for).
- `yarn turbo run test --filter=./packages/test-utils --filter=./apps/web --filter=./apps/guest-communication-agent` -
  the moved unit tests run in the package; the apps' remaining unit and integration tests still pass.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps
  still build (the helper is test-only and must not leak into app code).
- `yarn supabase start` - local stack up (idempotent).
- `yarn supabase db reset` - rebuild the local database from migrations and seed (local only).
- `yarn supabase test db` - every pgTAP file passes, including the three edited concurrent files
  connecting through `:'dblink_conn'`.
- `awk 'length > 100 { print FILENAME ":" FNR }' supabase/app_docs/plan-limits-cost-tracking.md` -
  prints nothing.
- `grep -rn "supabase_db_host-issebya\|password=postgres" supabase/tests` - only the default `\set`
  lines and header comments remain.
- `grep -rln "$(printf '\342\200\224')" packages/test-utils apps/web/tests apps/guest-communication-agent/tests supabase/tests supabase/app_docs docs README.md .adw apps/*/AGENTS.md apps/web/app_docs` -
  prints nothing (no em-dashes).
- `git diff --name-only origin/develop -- supabase/migrations` - prints nothing (no applied
  migration edited).

## Notes

- Commit scopes per `.adw/project.md`: this is a multi-workspace change (new package, both apps,
  `supabase/`), so commits are either unscoped or split per workspace (`db` for `supabase/`,
  `web`/`guest-communication-agent` for the app edits, `test-utils` for the new package). No
  `Co-Authored-By` line.
- Why a workspace package rather than a shared folder: both apps' `tsconfig.json` only include their
  own tree and resolve modules with `bundler`; a relative `../../../packages/...` import would work
  but sidesteps knip's workspace model. A `workspace:*` package is how `pricing` is already shared
  and knip tracks it.
- `PGHOST` inside the pg_prove container is `db` today (supabase CLI 2.116.0), which resolves from
  inside the db container too; that was verified. If someone runs these files through a host-side
  `pg_prove` with `PGHOST=127.0.0.1`, dblink would hit the refused trust rule; that is not a
  supported way to run them (the profile only runs `yarn supabase test db`), and the header comment
  should say the variables are the ones `supabase test db` sets.
- `\getenv` needs psql 15+; the pg_prove image runs psql 16.1. If a future image downgrades psql,
  the portable fallback is `\set dblink_host `echo "${PGHOST:-supabase_db_host-issebya}"`` (psql
  backtick shell expansion).
- pg_prove swallows `\echo`; to debug the connection string use a failing `is(:'dblink_conn', '')`
  temporarily, never commit it.
- Docs: no new `app_docs` feature doc for a chore; the package README is the doc and is indexed in
  `docs/conditional-docs.md`.
- No UI change; no E2E or screenshots needed.
