# Chore: conditional-docs says "Never plan a reset" for the local database

## Metadata

issue_number: `5`
adw_id: `bd83f801`
issue_json: `{"number":5,"title":"tech debt: docs/conditional-docs.md line 111 (Cross-cutting constraints, under supabase/config.toml) still ...","body":"Raised by the ADW review of PR #3 (run b827ac78). docs/conditional-docs.md still says 'The repository runs a single shared local database. Never plan a reset', contradicting .adw/project.md Tests, root AGENTS.md and supabase/app_docs/tenant-core-schema.md. Replace it with a statement that matches .adw/project.md Tests, then run yarn prettier --write docs/conditional-docs.md. Original issue: #1"}`

## Chore Description

`docs/conditional-docs.md` is the documentation index every planner reads before planning. Under
`## Cross-cutting constraints`, the `supabase/config.toml` entry (now at line 129, not 111 as the
issue says; later edits moved it) ends with:

```
    - The repository runs a single shared local database. Never plan a reset
```

That is stale. It came from the single-tenant setup. It contradicts:

- `.adw/project.md` `## Tests` (Database): `yarn supabase start`, then `yarn supabase db reset`,
  then `yarn supabase test db`, all against this project's own local Docker database
  (`project_id = "host-issebya"`, ports 5453x), which holds no real data.
- Root `AGENTS.md` `## Ports`: "ADW runs may start it, reset it and run `supabase test db`".
- `supabase/app_docs/tenant-core-schema.md` and `supabase/app_docs/guest-conversation-agent-rls.md`,
  which both list `yarn supabase db reset` in their test flow.

A planner that reads the index could refuse the reset the database test flow needs. Three earlier
plans (`specs/issue-1-...`, `specs/issue-2-...`, `specs/issue-6-...`) each had to call out this
contradiction in their Notes. The fix replaces that one bullet with a statement that matches the
profile: what the local database is, what plans may run against it, and what they must never run.
No other line changes.

## Relevant Files

Use these files to resolve the chore:

- `docs/conditional-docs.md` - the only file to edit. The `supabase/config.toml` entry at the end
  of `## Cross-cutting constraints` (lines 127 to 130) holds the stale bullet.
- `.adw/project.md` - source of truth for the wording: `## Tests` (Database paragraph), `## Ports`
  (54530 to 54539, never change them) and `## Protected` (no `link`, `db push`, `--linked`,
  `--db-url`). Read only; do not edit.
- `AGENTS.md` (root) - `## Ports` says the same thing; the new bullet must agree with it. Read only.
- `supabase/config.toml` - confirms `project_id = "host-issebya"` and the 5453x ports the new text
  cites. Read only.
- `supabase/app_docs/tenant-core-schema.md` - its test flow ("Against this project's own local
  database only (ports 5453x)") is the existing phrasing to stay consistent with. Read only.
- `.github/workflows/ci.yml` - its "No em-dashes" step fails the build on any em-dash outside
  `apps/guest-communication-agent`; the new text must use plain hyphens or commas.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Confirm the target lines

- Run `grep -n "Never plan a reset" docs/conditional-docs.md` and confirm exactly one hit, the last
  bullet of the `supabase/config.toml` entry under `## Cross-cutting constraints`.
- Run `grep -n "5453\|project_id" supabase/config.toml` to confirm the port range 54530 to 54539
  and `project_id = "host-issebya"` before citing them.

### 2. Replace the stale bullet

In `docs/conditional-docs.md`, replace this line:

```
    - The repository runs a single shared local database. Never plan a reset
```

with these two lines (same four-space indent, same `- ` bullet style as the sibling conditions):

```
    - The local Supabase is this project's own Docker database (`project_id = "host-issebya"`, ports 54530 to 54539; never change them). It holds no real data: plans may run `yarn supabase start`, `yarn supabase db reset` and `yarn supabase test db` against it, as `.adw/project.md` Tests prescribes
    - IMPORTANT: never plan `supabase link`, `supabase db push`, or any `supabase` command with `--linked` or `--db-url`; this repository is not linked to a hosted project
```

- Keep the `When changing local database configuration` condition above it unchanged.
- No em-dashes; no trailing period (siblings in this file end without one).
- Touch nothing else in the file.

### 3. Format

- Run `yarn prettier --write docs/conditional-docs.md`, then `git diff docs/conditional-docs.md`
  and confirm the diff is only the one removed line and the two added lines (prettier leaves long
  list items as they are).

### 4. Check for leftover contradictions

- Run `git grep -n "Never plan a reset\|single shared local database" -- ':!specs'` and confirm no
  hit. Hits under `specs/` are historical plans that quote the old text; leave them unchanged.

### 5. Run the Validation Commands

- Run every command in `Validation Commands` below and confirm each passes.

## Test Coverage

No test needed: this is a one-bullet documentation change in `docs/conditional-docs.md`, with no
code, schema or behaviour change. No test layer in the profile (`*.unit.test.ts`,
`*.integration.test.ts`, pgTAP) covers prose. The checks that do apply are the prettier format
check and the CI em-dash grep, both in Validation Commands.

No E2E or screenshot task: no user-visible flow changes, and the profile has no E2E suite yet.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `grep -c "Never plan a reset" docs/conditional-docs.md` - must print `0`: the stale statement is gone.
- `grep -n 'yarn supabase db reset' docs/conditional-docs.md` - must show the new bullet under `supabase/config.toml`.
- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'` - must print nothing (the CI em-dash rule).
- `yarn prettier --check .` - format check from the profile's Tests; the only check that reads the edited Markdown.
- `yarn turbo run typecheck` - repo-root-only change, so unfiltered per the profile; proves no regression.
- `yarn turbo run lint` - unfiltered, same reason.
- `yarn knip` - dead-code check from the profile's Tests.
- `yarn turbo run test` - unit tests, unfiltered; also what the lefthook pre-push hook runs.
- `yarn turbo run build` - unfiltered build for a repo-root-only change, as the profile's Build section says.

The database commands (`yarn supabase start`, `db reset`, `test db`) are not required: nothing under
`supabase/` changes.

## Notes

- The issue cites line 111; later edits to the index moved the bullet to line 129. Locate it by
  text, not by line number.
- `specs/issue-1-...`, `specs/issue-2-...` and `specs/issue-6-...` quote the old wording in their
  Notes. They are historical plans; do not edit them.
- `.adw/project.md` and root `AGENTS.md` already state the correct rule; this chore only brings the
  index into line with them, so neither needs a change.
- Commit with no scope (a `docs/` change), for example
  `docs: allow local supabase db reset in conditional-docs index`. No `Co-Authored-By`,
  "Generated with" or "Authored by" lines (profile Documentation section).
