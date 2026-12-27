# Agent instructions

## Documentation convention

Every workspace (this root, each `apps/*`, each `packages/*`) follows the
same four-file pattern, each file with one job:

- `README.md` - what the project is and how to use it. Human-facing.
- `ENGINEERING.md` - deep technical walkthrough. Only exists where there's
  real depth to document; not every workspace needs one. When it exists,
  the workspace's own `README.md` links to it.
- `AGENTS.md` - rules for an agent working in this codebase: conventions,
  gotchas, things that aren't obvious from reading the code.
- `CLAUDE.md` - just `@AGENTS.md`, nothing else. Claude Code reads
  `CLAUDE.md` by default, not `AGENTS.md`; this makes it pick up the same
  rules any other agent/tool would read from `AGENTS.md`, with a single
  source of truth instead of two files drifting apart.

Don't add project-specific reference material (architecture notes, env var
tables, deploy steps) to `AGENTS.md` or `CLAUDE.md`. That belongs in
`README.md` or `ENGINEERING.md`. `AGENTS.md` is for behavioral rules only.

## Repo-wide conventions

- Yarn only (Berry, pinned via `packageManager` in `package.json` +
  corepack), never npm or npx.
- Conventional-commit messages. No `Co-Authored-By` trailer.
- lefthook runs on every commit (format, lint, typecheck, knip on staged
  files, and the tracked-files em-dash check) and every push (tests). Hooks install automatically via
  `postinstall` on `yarn install`, no manual step.
- Workspaces live under `apps/*` and `packages/*`, orchestrated by Turborepo.

## Migration rules (backward compatibility)

A release runs the migration before the new build is live, and a rollback runs old code on the new
schema. So every migration must work with the code that is in production now.

- A new column is nullable or has a constant default. No volatile default.
- No `DROP`, `RENAME` or column type change in the same release as the code that stops using the old
  shape. Expand first (add the new shape, write both), contract in a later release, after no deployed
  code uses the old shape.
- `SET NOT NULL` only after an earlier release backfilled the column and its code always writes it.
- Functions are part of the shape: the apps call them by name through RPC. Prefer
  `create or replace` with the same arguments, or a new function next to the old one. Dropping and
  recreating one is allowed only when every call from the production code still works (added
  arguments have defaults, the result keeps its existing fields).
- Tightening counts too, and the lint does not see it: a stricter `CHECK`, a new `UNIQUE`, a revoked
  grant or a narrower RLS policy must accept everything the production code does.
- Do not hide such statements in a `do` block; squawk does not read inside it.
- An intentional exception is one comment on the line above the statement, naming the release:
  `-- squawk-ignore ban-drop-column -- unused since v0.3.0`. For a compatible drop and recreate:
  `-- squawk-ignore ban-drop-function -- recreated below, callers from v0.3.0 still work`.
- A new test in `supabase/tests/` that checks the exact catalog (an allowlist, a whole JSON row) starts
  its description with `[schema]`, so it only warns when it runs on a newer schema. A test about
  content uses containment (`@>`) instead of whole-row equality.
- Check with `yarn lint:migrations`.

## Finding the right documentation

Before planning or implementing, read `docs/conditional-docs.md`. It indexes every
reference document in the repo by _when to read it_, so you read the two or three
that apply to your task instead of everything or nothing. Always read the target
workspace's own `AGENTS.md` as well.

When you add documentation, add an entry for it there.

`.adw/project.md` is this repository's ADW profile: the toolkit's slash commands
read it before anything else for the workspaces, ports, install, build and test
commands, protected actions and documentation locations, so keep it in step with
this file whenever one of those facts changes.

## Environment files

- Root `.env.development` holds AI Developer Workflow (ADW) configuration only.
- Each workspace's own `.env.development` / `.env.production` holds that
  application's environment.
- `.env.development` is local, `.env.production` is production. Never put a local
  value in `.env.production`.

## Ports

Root `yarn dev` is the local entry point (web, agent, Inngest Dev Server, local Supabase).

`apps/guest-communication-agent` defaults to 3005. Never start a second dev server for it.

`apps/web` defaults to 3011 and takes `PORT` from the environment.

8288 is the Inngest Dev Server that `yarn dev` starts; `yarn dev:inngest` starts it alone.

The local Supabase of this project uses ports 54530 to 54539 and `project_id = "host-issebya"`, so
it never collides with issebya (5433x) or edit-issebya (5443x). It holds no real data: ADW runs may
start it, reset it and run `supabase test db`. This repository is never linked to a hosted
Supabase project; never run `supabase link`, `supabase db push` or anything with `--linked`
or `--db-url`. The only two exceptions are workflows, which GitHub runs; never run their commands by
hand: `.github/workflows/migrations.yml` (production, the only user of `SUPABASE_DB_URL`) and
`.github/workflows/staging-e2e.yml` (staging, only `STAGING_SUPABASE_DB_URL`).
