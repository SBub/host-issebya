# Chore: Give the agent a unique Inngest app id (`host-issebya-agent`)

## Metadata

issue_number: `289`
adw_id: `290b229c`
issue_json: ``{"number":289,"title":"Give the agent a unique Inngest app id (host-issebya-agent) before the first deploy","body":"## Why\n\nThe agent app registers with Inngest as `new Inngest({ id: \"guest-communication-agent\" })` (`apps/guest-communication-agent/src/lib/inngest.ts`). That is the same app id as the older issebya.homes guest agent this repo was started from, which runs in production on Inngest. If host-issebya's first production deploy syncs into an Inngest account or environment that also holds the issebya.homes app, Inngest treats it as the same app and replaces its function list and URL, breaking a production system we must not touch. A unique id removes the risk whichever Inngest account is used, and reads better in the Inngest dashboard next to the web app's sender id `host-issebya-web`.\n\n## Scope\n\n- Change the agent's Inngest client id to `host-issebya-agent`.\n- Update every test, fixture, doc or script that asserts or mentions the old id (for example `app_docs`, `README.md`, `AGENTS.md`, `ENGINEERING.md`, `packages/dev-stack` if it names the app for the local Inngest Dev Server).\n- Function ids stay as they are (`guest-reply`, `outbox-worker`, ...). Event names stay as they are.\n- Local dev: the Inngest Dev Server must still discover the app at `/api/inngest` after the change.\n\n## Out of scope\n\nNo database changes. No change to `apps/web` (its sender id is already `host-issebya-web`).\n\n## Acceptance\n\n- `git grep -n '\"guest-communication-agent\"' -- apps/guest-communication-agent/src` finds no Inngest client id (the npm workspace name `guest-communication-agent` stays).\n- Typecheck, lint, knip and all tests pass.\n"}``

## Chore Description

The agent app registers with Inngest as `new Inngest({ id: "guest-communication-agent" })`. The
older issebya.homes guest agent, which runs in production, uses the same app id. Inngest identifies
an app by this id, so if both ever sync into one Inngest environment, the later sync replaces the
other app's function list and URL. Change the id to `host-issebya-agent` before the first production
deploy, and pin it with a test so it cannot silently go back.

What stays the same:

- The Yarn workspace name `guest-communication-agent`, its directory, and every path, `--filter`,
  `turbo.json` key and commit scope that uses it.
- Every function id (`guest-reply`, `outbox-worker`, ...) and every event name.
- The `/api/inngest` route, port 3005 and the Dev Server command. The Dev Server finds the app by
  URL (`-u http://localhost:3005/api/inngest`), not by id, so local discovery is not affected.
- `apps/web` (sender id `host-issebya-web`) and the database.

Research result: a `git grep` over the tracked files (excluding `specs/`, `yarn.lock` and
`supabase/legacy-migrations/`) finds the old id used as an Inngest app id in one place only,
`apps/guest-communication-agent/src/lib/inngest.ts`. Every other match is the workspace name or a
path. No test, fixture, script, README, `AGENTS.md`, `app_docs` file or `packages/dev-stack` file
names the Inngest app id, so none of them needs a rename.

## Relevant Files

Use these files to resolve the chore:

- `AGENTS.md`, `.adw/project.md`: repository rules, protected actions and validation commands.
- `apps/guest-communication-agent/AGENTS.md`: the comment rule for this app (only genuine
  landmines, each stated once, no changelog-shaped comments).
- `docs/conditional-docs.md`: its conditions point to the agent's `AGENTS.md`, `README.md` and
  `ENGINEERING.md` for this change. No new document is created, so it needs no new entry.
- `apps/guest-communication-agent/src/lib/inngest.ts`: **edit**. Holds the client and its id.
- `apps/guest-communication-agent/tests/app/inngest-route.unit.test.ts`: **edit**. Already mocks
  `serve` and pins the registered function ids; the app id is pinned here too.
- `apps/guest-communication-agent/ENGINEERING.md`: **edit**. Section 1 describes the route and the
  test; it should state the app id.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts`: read only. Passes the client to
  `serve`, which is what registers the app id.
- `packages/dev-stack/src/services.ts` and `apps/guest-communication-agent/package.json`: read only.
  They confirm that the Dev Server discovers the app by URL.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Pin the app id in the route test

In `apps/guest-communication-agent/tests/app/inngest-route.unit.test.ts`:

- Add `client: { id: string }` to the type of the mocked `serve`'s `_options`, next to `functions`.
- Add a second test, for example `it("registers under the app id host-issebya-agent", ...)`, that
  expects `serve.mock.calls[0]?.[0].client.id` to be `"host-issebya-agent"`. Give it a short comment
  with the reason: an app with the same id in the same Inngest environment replaces this one.
- Leave the existing function id test and its list unchanged.
- Run `yarn turbo run test --filter=./apps/guest-communication-agent` and confirm that only the new
  test fails, showing `guest-communication-agent` as the received value.

### 2. Change the client id

In `apps/guest-communication-agent/src/lib/inngest.ts`:

- Change the id to `"host-issebya-agent"`.
- Extend the comment above the client with the landmine, stated as a plain fact: the id must be
  unique in the Inngest environment, because Inngest treats a sync from another app with the same id
  as this app and replaces its functions and URL. Do not describe the previous value. Keep the
  existing `INNGEST_DEV` comment.

### 3. State the app id in ENGINEERING.md

In section 1 of `apps/guest-communication-agent/ENGINEERING.md`, extend the paragraph about
`/api/inngest`: the app registers with Inngest as `host-issebya-agent` (`src/lib/inngest.ts`), which
differs from the workspace name on purpose and must be unique in the Inngest environment. Mention
that `tests/app/inngest-route.unit.test.ts` pins the id as well as the function list.

### 4. Check that no old app id is left

- `git grep -n '"guest-communication-agent"' -- apps/guest-communication-agent/src` must print
  nothing (exit code 1 is the expected result here).
- `git grep -n 'new Inngest(' -- apps packages` must show `host-issebya-agent` once, in the agent,
  and `host-issebya-web` everywhere in `apps/web`.
- `git diff --stat` must list only the three edited files, plus this plan if it is not committed yet.

### 5. Run the validation commands

Run every command in `Validation Commands` and fix any failure at its cause.

## Test Coverage

- Unit (`*.unit.test.ts`, Vitest), in
  `apps/guest-communication-agent/tests/app/inngest-route.unit.test.ts`: the client passed to `serve`
  has the id `host-issebya-agent`. It fails without this change. Nothing currently catches a changed
  or colliding app id, because every other test passes whatever the id is.
- No integration, pgTAP or DOM test: the database, function behaviour and UI do not change.
- No E2E spec or review screenshots: the profile has no E2E suite and no user-visible flow changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent`: the widened mock type and the
  client compile.
- `yarn turbo run lint --filter=./apps/guest-communication-agent`: ESLint passes on the edited files.
- `yarn prettier --check .`: formatting, including the Markdown files and this plan.
- `yarn knip`: no dead code or unused export.
- `yarn turbo run test --filter=./apps/guest-communication-agent`: the new app id test and all
  existing tests pass, with the function id list unchanged.
- `yarn turbo run build --filter=./apps/guest-communication-agent`: the app builds and `/api/inngest`
  is still a route.
- `yarn check:em-dash`: no em-dash in tracked files (also run by lefthook and CI).

## Notes

- Never start a dev server or the Inngest Dev Server to check this (profile, Protected and Ports).
  Local discovery is by URL, and neither the URL nor the route changes.
- After merging, a developer whose Dev Server was already running should restart `yarn dev`, so the
  Inngest UI does not keep listing the app under its old id.
- To Inngest, a new id is a new app. The issue states that host-issebya has not been deployed yet, so
  there is no old app to archive and there are no runs to migrate.
- Older files in `specs/` are historical records; do not edit them.
- Suggested commit: `chore(guest-communication-agent): use a unique Inngest app id`, without a
  `Co-Authored-By` trailer.
