# ADW project profile

The ADW (AI Developer Workflow) profile of this repository. The toolkit's slash commands
(`.claude/commands/*.md`, a symlink into `adw-toolkit/commands/`) read it before anything else:
what this repository is, how it installs, builds and tests, which ports are reserved, what must
never run here. Committed so every worktree under `trees/<adw_id>/` carries it. The nine `##`
headings and their order are a contract with those commands (`adws/PROFILE.md` in the toolkit):
add facts under them, never rename or reorder them. Root `AGENTS.md` stays the rule book.

## Identity

- name: `host-issebya`, the multi-tenant guest agent. The design every issue builds from is
  `docs/design/multi-tenant.md` (decisions D1 to D10, testing plan, build plan in section 9).
- kind: `monorepo`. Yarn workspaces `apps/*` and `packages/*` under Turborepo. No Python.
- default branch: `develop`. `main` is production; never base a branch on it.
- package manager: Yarn 4.6.0 (Berry, pinned via `packageManager`, provided by corepack). Never
  `npm`, `npx`, `pnpm` or `bun`.
- Node: 24.14.0 (`volta` pin in `package.json`).

## Workspaces

| name                      | path                             | dev command                                    | port variable | default port | health URL               | ADW may start               |
| ------------------------- | -------------------------------- | ---------------------------------------------- | ------------- | ------------ | ------------------------ | --------------------------- |
| guest-communication-agent | `apps/guest-communication-agent` | `yarn workspace guest-communication-agent dev` | none          | 3005         | none (Inngest functions) | never                       |
| web                       | `apps/web`                       | `yarn workspace web dev`                       | `PORT`        | 3011         | `/`                      | never (see E2E under Tests) |
| dev-stack                 | `packages/dev-stack`             | none (it is root `yarn dev`)                   | -             | -            | -                        | never                       |
| test-utils                | `packages/test-utils`            | none (library)                                 | -             | -            | -                        | no                          |
| unit-names                | `packages/unit-names`            | none (library)                                 | -             | -            | -                        | no                          |
| supabase                  | `supabase`                       | `yarn supabase start` (local Docker)           | -             | 54531 (API)  | -                        | yes, see Tests              |

- `guest-communication-agent` is the multi-tenant guest agent and the background jobs (emails,
  bookings, billing, Connect, iCal, online evals), all Inngest functions behind `/api/inngest`.
- `web` is the browser app (Next.js App Router): email OTP login, host dashboard, public unit
  pages. It uses only the anon key and the user's session. Its dev server is never started: it
  is checked by build, typecheck, lint, tests and the E2E suite, which starts its own production build.
- `dev-stack` is root `yarn dev`: preflight checks, local Supabase (status, start, signing key
  check, pending migrations), then web (3011), agent (3005) and the Inngest Dev Server (8288) in
  one log stream. ADW never runs it. Its services live in `SERVICES` in `packages/dev-stack/src/services.ts`.
- `test-utils` holds the shared test helpers (`probeFetch`) for the apps' tests. Only test code
  imports it, never app `src/`.
- `unit-names` holds the unit-name normalisation (`normalize`, `isWordChar`, `nameWords`) shared by
  the web KB warnings and the agent's other-unit secret check.
- `supabase` is not a yarn workspace: `supabase/migrations/` holds the schema, `supabase/tests/`
  the pgTAP tests. `supabase/legacy-migrations/` is the old single-tenant schema, kept for
  reference only and never applied.

## Install

From the worktree root, in order. The main checkout is two directories up from `trees/<adw_id>/`.

1. Copy from the main checkout, each only if it exists there, preserving its path: `.env.development`
   (root, ADW configuration), `apps/guest-communication-agent/.env.development` and
   `apps/web/.env.development`. Never copy `.env.example`; never invent a value for a missing
   file, report it.
   Also copy `supabase/signing_keys.json` (the local ES256 agent signing key, gitignored, never
   committed) when it exists there; if it does not, report it. `supabase/config.toml` points
   `[auth] signing_keys_path` at it, and every `yarn supabase` command fails while it is missing.
   To make one: `echo '[]' > supabase/signing_keys.json` then
   `yarn supabase gen signing-key --algorithm ES256` (answer yes to overwrite).
2. `yarn install --immutable` (`postinstall` runs `lefthook install`).
3. `yarn workspace web playwright install chromium` (the browser of the E2E suite; does nothing when
   it is already installed).
4. Verify with `yarn turbo run build` (unfiltered).

Must NOT run here: any dev server.

## Build

- `yarn turbo run build --filter=./apps/<dir>` (repeat `--filter` per target workspace);
  `yarn turbo run build` for a repo-root-only or `supabase/`-only change, or an unknown target.
- `--filter` takes the directory path, never the package name.

## Tests

In the order the test phase runs them (`<path>` as in Build; drop `--filter` for a repo-root-only
change): typecheck `yarn turbo run typecheck --filter=<path>`; lint `yarn turbo run lint --filter=<path>`
(autofix `lint:fix`); format `yarn prettier --check .` (write `yarn prettier --write .`); dead code
`yarn knip`; unit `yarn turbo run test --filter=<path>` (Vitest); build as above.

Database (whenever `supabase/` changed, and always once `supabase/tests/` exists), after the above:
`yarn supabase start` (idempotent, reuses a running instance), then `yarn supabase db reset`
(local only: rebuilds the local database from `supabase/migrations/` and `supabase/seed.sql`),
then `yarn supabase test db` (pgTAP, every file in `supabase/tests/`). All three act only on this
project's own local Docker database (`project_id = "host-issebya"`, ports 5453x), which holds no
real data. Leave it running at the end.

Migration lint (whenever `supabase/migrations/` changed; no database needed): `yarn lint:migrations`
runs squawk on the migration files that are new compared with `origin/develop`.

Test layers a plan may use: `*.unit.test.ts` (Vitest, pure logic), `*.integration.test.ts`
(Vitest in `apps/web` and `apps/guest-communication-agent`, against the local Supabase; skipped
when it is not running, and in `apps/guest-communication-agent` also when the running stack does
not publish the `kid` of `supabase/signing_keys.json`),
`*.dom.test.tsx` (Vitest jsdom project in `apps/web`, component tests with `@testing-library/react`),
`supabase/tests/*.test.sql` (pgTAP: schema, constraints, RLS and tenant isolation). Design rule: a new table is not done until
it has its isolation tests (see the testing plan in `docs/design/multi-tenant.md`). With
`REQUIRE_LOCAL_STACK=1` the integration tests fail instead of skipping, and with `REQUIRE_OTP_CODE=1`
the web login never falls back to the token hash; both are set only in the CI `db` job.

Workflows: `actionlint <file>` checks a changed file in `.github/workflows/`, when it is installed.

E2E (whenever `apps/web` or `supabase/` changed), last, after the database steps and never next to a
build (both write `apps/web/.next`):
`set -a; . ./.ports.env; set +a; E2E_BASE_URL="http://localhost:$PORT" yarn workspace web e2e`.
Playwright builds `apps/web`, starts it on this run's `PORT` and stops it at the end. It needs the
local Supabase running, no reset and no secret. The two `@stripe` flows always
skip locally (they run on staging only); never pass a Stripe key to the suite by hand. Its rows start with `e2e-` and stay in the local
database. Details: `apps/web/app_docs/e2e.md`.

`yarn workspace guest-communication-agent eval` (the tenant agent's eval suite: real model, costs
money) is never run by the test phase; only its offline smoke test runs inside `yarn turbo run test`.

lefthook runs prettier, lint, typecheck, knip and `yarn check:em-dash` on every commit and `yarn turbo run test` on every
push. Never bypass it.

## Ports

- Local Supabase uses 54530 to 54539 (`supabase/config.toml`). Never change them: issebya uses
  5433x and edit-issebya 5443x on the same machine.
- 54535 is the local mail catcher's SMTP port (`[inbucket] smtp_port`), used by the outbox worker
  of `guest-communication-agent`; its web UI is 54534. Both sit inside that range.
- 3005 (`guest-communication-agent`) is its default dev port; ADW never starts it.
- 8288 is the Inngest Dev Server, started by root `yarn dev` or alone by `yarn dev:inngest`; ADW
  never starts it.
- 3011 (`web`) is its default dev port (`PORT` overrides it); ADW never starts the dev server. The
  E2E suite serves its production build on this run's `PORT`.
- 3000 is the default port of the E2E suite (`E2E_BASE_URL`); ADW always passes this run's `PORT`.
- This run's port is in `.ports.env` at the worktree root (`PORT`, `BACKEND_PORT`, `FRONTEND_PORT`,
  `SERVICES_PORT`), written by the engine. Source it; never write, edit or delete it.

## Protected

- Never touch a hosted Supabase project. Never run `supabase link`, `supabase db push`, any
  `supabase` command with `--linked` or `--db-url`, or `supabase db reset --linked`. Only the local
  commands listed under Tests are allowed. This repository is not linked to any hosted project.
  The only two exceptions are workflows that GitHub runs: `.github/workflows/migrations.yml`
  (production) and `.github/workflows/staging-e2e.yml` (staging, only with
  `STAGING_SUPABASE_DB_URL`). Never run their commands by hand, never start them with
  `gh workflow run`, and never add another place that uses `SUPABASE_DB_URL` or
  `STAGING_SUPABASE_DB_URL`.
- Never edit an applied migration in `supabase/migrations/`; add a new one
  (`yarn supabase migration new <name>`). Never apply anything from `supabase/legacy-migrations/`.
  A migration whose `migrate` run failed is not applied and is repaired in place (`README.md`,
  Releasing).
- Every new migration follows "Migration rules (backward compatibility)" in root `AGENTS.md`. Never
  add a `squawk-ignore` comment only to make the lint pass, and never add an exclusion to
  `.squawk.toml` for a single migration. A plan that needs a destructive change splits it: this
  issue expands, a follow-up issue in a later release contracts.
- Never start a dev server for `guest-communication-agent`.
- Never run root `yarn dev`, `yarn dev:web`, `yarn dev:agent` or `yarn dev:inngest`
  (they start dev servers).
- Never use the service role key in `apps/web` app code (`src/`): anon key and the user's session
  only. The only exceptions are the local-only `scripts/admin-set-plan.ts` and
  `scripts/admin-usage.ts`, which read it from `yarn supabase status -o env` and refuse a
  non-local URL, and for the E2E suite `e2e/support/` and `scripts/e2e-cleanup*.ts`.
- Never run `yarn workspace web e2e:cleanup` with `E2E_ALLOW_CLEANUP` set, and never point the E2E
  suite at a hosted app or Supabase.
- Never `npm`, `npx`, `pnpm` or `bun`. A new dependency is `yarn workspace <name> add <pkg>`, or
  `yarn add -D <pkg>` at the root.
- Never pass `--no-verify`; never weaken a rule, a type, an RLS policy or a test to make a check
  pass.
- Never kill a process this run did not start.
- Never read, print or copy a secret into a tracked file; never fabricate an env value.
- Never put project tests under `.claude/commands/e2e/` (a symlink into the shared toolkit).
- No em-dash (U+2014) in any file, specs and patch specs included; never write the character,
  even inside a grep. Check with `yarn check:em-dash` (tracked files only, also run by lefthook
  pre-commit and CI); never a recursive `grep -r` over directories, which also scans `.next/` and
  `node_modules/`.

## Documentation

- Plans: `specs/issue-<issue_number>-adw-<adw_id>-sdlc_planner-<slug>.md`; patch plans:
  `specs/patch/patch-adw-<adw_id>-<slug>.md`.
- Feature docs: `<workspace path>/app_docs/<slug>.md` (for database work: `supabase/app_docs/<slug>.md`).
  One doc per feature.
- Index to update: `docs/conditional-docs.md`, one section per workspace; append the entry at the
  end of that section with two or three "when to read" conditions.
- Read before planning: root `AGENTS.md`, `docs/design/multi-tenant.md` (the decisions the issue
  names), the target workspace's `AGENTS.md`, then the matching `docs/conditional-docs.md` entries.
- Commits: Conventional Commits with the workspace name as scope (`guest-communication-agent`,
  `db` for `supabase/`); no scope for `specs/`, `docs/`, root config or a
  multi-workspace change. No `Co-Authored-By`, "Generated with" or "Authored by" lines.
- Required trailer: none. The engine's `Deploy-Preview: yes` trailer is harmless here (no Vercel
  project yet); slash commands never add or strip it.

## Review

- No browser review: every workspace, `apps/web` included, is reviewed from the diff, the plan and
  the test output, the E2E result included. For database work the reviewer checks against
  `docs/design/multi-tenant.md`: every table has `tenant_id` where the design says so, every
  UNIQUE and constraint from D2 is present, RLS is enabled on every table, and the pgTAP
  isolation tests cover each table.
- For each new file in `supabase/migrations/` the reviewer checks "Migration rules (backward
  compatibility)" in root `AGENTS.md`, including what the lint cannot see: `do` blocks, tighter
  constraints, grants and policies, function signatures, and whether the release named in an ignore
  comment really stopped using the old shape. A violation is a `blocker`.
- Browser automation (`.mcp.json`, `playwright-mcp-config.json`) is not used by the E2E suite,
  which runs through `yarn workspace web e2e`.
