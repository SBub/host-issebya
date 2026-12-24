# Chore: Tracked-files em-dash check, plus iCal feed email and parse follow-ups

## Metadata

issue_number: `171`
adw_id: `5b806e7b`
issue_json: `{"number":171,"title":"tech debt: The spec's last Validation Command, grep -rnP \"\\x{2014}\" specs/issue-154-...md supabase apps/guest-...","body":"(see Chore Description: tracked-files em-dash check; folded #173 comment move; review follow-ups of PR #172 / #155 on emails.ts and parse-feed.ts)"}`

## Chore Description

Four small, independent pieces of work in one branch.

1. **Em-dash check limited to tracked files (the main finding).** The profile rule "No em-dashes
   in any file" has no reusable command, so planners hand-write `grep -rnP "\x{2014}" ...` over
   whole directories. That grep also scans gitignored build output
   (`apps/guest-communication-agent/.next/server/chunks/`, bundled third-party code) and
   `node_modules/`, so it fails after any `yarn turbo run build` and has to be read by hand. CI
   already has an inline "No em-dashes" step in `.github/workflows/ci.yml` (job `check`) using
   `git grep`, but it is not callable locally and not in lefthook. Fix: add
   `scripts/check-no-em-dash.sh` that scans only tracked files and exits 1 on any match, expose it
   as root `yarn check:em-dash`, run it in lefthook pre-commit and in the CI `check` job (replacing
   the inline step), and name it in the `.adw/project.md` Protected rule so specs use it.
   Owner rule (2026-12-17): never write the em-dash character (U+2014) in ANY file, including
   specs, patch specs and grep instructions. In shell, produce it from bytes (`$'\xe2\x80\x94'`);
   in prose write "U+2014"; to search by hand write `grep -nP "\x{2014}"`.

2. **Comment placement (folded from #173).** In
   `apps/guest-communication-agent/src/outbox/emails.ts` the comment
   `// The feed host, never the feed URL.` sits above `function utcMinute(iso: string)`. Move it
   back directly above `export function hostIcalFeedFailingEmail(`, so `utcMinute` has no comment
   above it. No behaviour change.

3. **Degraded vs failing wording (review of PR #172, #155).** `record_ical_fetch_failure` (migration
   `20261217194309_ical_feed_degraded.sql`) queues `host_ical_feed_failing` when the feed has had
   no success for 24 hours OR `degraded_since` is 24 hours old. `hostIcalFeedFailingEmail` picks
   the degraded wording only when `consecutiveFailures === 0`. So a degraded feed (degraded for
   over 24 hours, last success minutes ago) whose next fetch fails gets "has not synced since
   <failingSince>" with `failingSince` = `last_success_at` minutes ago, and the subject "has not
   synced for 24 hours", which is false. New rule: use the degraded wording (subject and intro,
   "Some events ... could not be read since <degraded_since>") whenever `degradedSince` is set and
   is at least 24 hours before `now`, or `degradedSince` is set and `consecutiveFailures === 0`
   (today's degraded-only case, unchanged); otherwise the failing wording (feed really has not
   synced for 24 hours). This needs a `now` input: add a third parameter `now: Date = new Date()`
   to `hostIcalFeedFailingEmail` (same pattern as `markSent(row, id, now = new Date())` in
   `outbox-db.ts`). `process-outbox.ts` keeps calling it with two arguments.

4. **Article for source "other" (review of PR #172).** `ICAL_SOURCE_LABELS.other` and the fallback
   are `"an external"`, giving "The an external calendar ..." (failing wording) and "Some events in
   the an external calendar ..." (degraded wording). Change the label and the fallback to
   `"external"`, so both read "The external calendar" / "the external calendar". Subjects already
   say "a calendar" and are unaffected.

5. **parse-feed throw before the UID (review of PR #172, #155).** In
   `apps/guest-communication-agent/src/ical/parse-feed.ts`, an event whose processing throws before
   its UID is read (for example in `hasProperty("rrule")` or reading `status`/`uid`) reaches
   `catch { countInvalid(); }` with `uid === null` and `missingUid === false`, so it counts as
   `skipped.invalid` without adding to `invalidUids`. `sync-decision.ts` marks the feed degraded
   only through `invalidUids` (keep_uids) or `skipped.noUid` (unreadable_events), so such an event
   is silently dropped and the feed is NOT marked degraded, against "invalid > 0" in #155. Fix:
   in `countInvalid`, count as `noUid` whenever no UID was read (`missingUid || uid === null`), so
   the apply passes it as an unreadable event and marks the feed degraded.

Workspaces touched: repo root (script, `package.json`, `lefthook.yml`, CI, `.adw/project.md`,
docs) and `apps/guest-communication-agent`. No `supabase/` change (the SQL already queues the
email correctly; only the email wording was wrong).

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - Protected section line "No em-dashes in any file." must name
  `yarn check:em-dash`; Tests section lists the lefthook commands (add it there too).
- `AGENTS.md` - repo-wide conventions (lefthook list, yarn only); read before changing.
- `README.md` - root overview; no change required, read for context.
- `docs/conditional-docs.md` - documentation index; the `Cross-cutting constraints` section gets an
  entry for the new script; the `apps/guest-communication-agent` entries for
  `outbox-email-notifications.md` and `ical-import-sync.md` match this task.
- `package.json` - root scripts; add `"check:em-dash": "bash scripts/check-no-em-dash.sh"`.
- `lefthook.yml` - pre-commit commands; add an `em-dash` command (no glob, runs on every commit).
- `.github/workflows/ci.yml` - job `check` has the inline "No em-dashes" step to replace with
  `yarn check:em-dash` (after "Install dependencies").
- `scripts/vercel-ignore.sh` - existing root bash script; copy its style (shebang, header comment,
  executable bit).
- `knip.json` - dead-code config; a `.sh` script is not in its scope, confirm `yarn knip` stays
  clean.
- `apps/guest-communication-agent/AGENTS.md` - workspace rules; read before editing.
- `apps/guest-communication-agent/src/outbox/emails.ts` - comment move, `ICAL_SOURCE_LABELS`
  article fix, `now` parameter and degraded/failing selection in `hostIcalFeedFailingEmail`.
- `apps/guest-communication-agent/src/outbox/process-outbox.ts` - caller
  (`planHostIcalFeedFailing`); stays `hostIcalFeedFailingEmail(ctx, deps.webAppUrl)`; read to
  confirm the `recovered` skip is unchanged.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts` - `hostIcalFeedFailingEmailContext`
  maps `failing_since` / `degraded_since`; read only.
- `supabase/migrations/20261217194309_ical_feed_degraded.sql` - `record_ical_fetch_failure` and
  `outbox_ical_feed_failing_email` (lines ~200-290): defines when the email is queued and that
  `failing_since = coalesce(last_success_at, created_at)`. Read only; never edit an applied
  migration.
- `apps/guest-communication-agent/src/ical/parse-feed.ts` - `countInvalid` fix.
- `apps/guest-communication-agent/src/ical/sync-decision.ts` - shows `unreadableEvents =
skipped.noUid` and `keepUids = invalidUids`; read only, to confirm the fix makes the feed
  degraded.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts` - existing
  `hostIcalFeedFailingEmail` tests; the case "keeps the failing wording for a failing feed that is
  also degraded" changes meaning and must be rewritten; new cases added.
- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts` - add the throwing-event
  test.
- `apps/guest-communication-agent/tests/ical/ical-degraded-email.integration.test.ts` - calls
  `hostIcalFeedFailingEmail` with two arguments for a degraded feed with zero failures; must keep
  passing unchanged.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - documents the failing
  calendar email; update the wording rule.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md` - documents skip counts and
  degraded feeds; update the noUid rule.

### New Files

- `scripts/check-no-em-dash.sh` - tracked-files em-dash check (executable).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add `scripts/check-no-em-dash.sh`

- Create the file with `#!/usr/bin/env bash` and `set -u`, a short header comment: "Profile rule:
  no em-dash (U+2014) in any tracked file. Scans only files git tracks, so build output
  (`.next/`) and `node_modules/` never count. Exit 1 on any match." Never put the character
  itself in the file.
- Body (bytes, not the character, so the script never matches itself):
  ```bash
  cd "$(git rev-parse --show-toplevel)" || exit 2
  LC_ALL=C git grep -n -I $'\xe2\x80\x94' -- .
  status=$?
  if [ "$status" -eq 0 ]; then
    echo "Em-dash (U+2014) found in the tracked files above; replace each with a hyphen or rephrase." >&2
    exit 1
  fi
  if [ "$status" -eq 1 ]; then
    exit 0
  fi
  echo "check-no-em-dash: git grep failed (exit $status)." >&2
  exit "$status"
  ```
  (`git grep` exits 0 on a match, 1 on none, above 1 on an error; it reads the working-tree
  content of tracked files, so a fix not yet staged is seen too.)
- `chmod +x scripts/check-no-em-dash.sh` and make sure git records mode 100755
  (`git update-index --chmod=+x` after adding if needed).

### 2. Expose it as `yarn check:em-dash`

- In root `package.json` `scripts`, add `"check:em-dash": "bash scripts/check-no-em-dash.sh"`
  (after `"knip"`).

### 3. Run it in lefthook pre-commit

- In `lefthook.yml` under `pre-commit.commands`, add:
  ```yaml
  em-dash:
    # Profile rule: no em-dash in any tracked file (scripts/check-no-em-dash.sh).
    run: yarn check:em-dash
  ```
  No `glob`, so it runs on every commit whatever is staged.

### 4. Use it in CI

- In `.github/workflows/ci.yml`, job `check`, replace the inline "No em-dashes" step body with
  `run: yarn check:em-dash` (keep the step name and the `# Profile rule: no em-dashes in any
file.` comment, placed after "Install dependencies").

### 5. Name the command in the planner guidance

- `.adw/project.md`, `## Protected`: replace `- No em-dashes in any file.` with: "No em-dash
  (U+2014) in any file, specs and patch specs included; never write the character, even inside
  a grep. Check with `yarn check:em-dash` (tracked files only, also run by lefthook pre-commit and
  CI); never a recursive `grep -r` over directories, which also scans `.next/` and
  `node_modules/`." Do not rename or reorder any `##` heading.
- `.adw/project.md`, `## Tests`: in the lefthook sentence, add the em-dash check to the pre-commit
  list ("prettier, lint, typecheck, knip and `yarn check:em-dash`").
- `AGENTS.md` lefthook bullet: add "em-dash check" to the pre-commit list ("format, lint,
  typecheck, knip on staged files, and the tracked-files em-dash check").
- `docs/conditional-docs.md`, section `## Cross-cutting constraints`: append an entry
  `scripts/check-no-em-dash.sh` (read the file header) with conditions: "When a plan or spec needs
  to check the no-em-dash rule: run `yarn check:em-dash`, never a recursive grep" and "When
  changing lefthook pre-commit or the CI `check` job".

### 6. Move the comment in `emails.ts`

- In `apps/guest-communication-agent/src/outbox/emails.ts`, delete
  `// The feed host, never the feed URL.` from above `function utcMinute(` and put it on the line
  directly above `export function hostIcalFeedFailingEmail(`.

### 7. Fix the article for source "other"

- In the same file, `ICAL_SOURCE_LABELS.other: "external"` and the fallback
  `ICAL_SOURCE_LABELS[ctx.source] ?? "external"`. Both intros already prefix "The"/"the", so the
  text reads "The external calendar (host) linked to ..." and "Some events in the external
  calendar ...".

### 8. Pick the degraded wording by age of `degradedSince`

- In `hostIcalFeedFailingEmail`, add a third parameter `now: Date = new Date()` and a module
  constant `const DAY_MS = 86_400_000;`.
- Replace the `degraded` computation with:
  ```ts
  // Degraded for 24 hours wins: a failed fetch on a degraded feed may follow a success minutes
  // ago, so "has not synced for 24 hours" would be false (record_ical_fetch_failure queues for
  // either reason).
  const degradedFor24h =
    ctx.degradedSince !== null && now.getTime() - Date.parse(ctx.degradedSince) >= DAY_MS;
  const degraded = ctx.degradedSince !== null && (ctx.consecutiveFailures === 0 || degradedFor24h);
  ```
  Keep the existing `since`, `intro` and `subject` selection driven by `degraded`.
- Leave `process-outbox.ts` calling it with two arguments (production uses the default `now`).

### 9. Count an event that throws before its UID as `noUid`

- In `apps/guest-communication-agent/src/ical/parse-feed.ts`, in `countInvalid`, change
  `if (missingUid) {` to `if (missingUid || uid === null) {` and update the comment above it to:
  "An event without a readable UID (missing, or not read yet because reading threw) counts as
  noUid, so the apply marks the feed degraded; it still has its dates read, so an old one counts
  as old."

### 10. Unit tests: `emails.unit.test.ts`

- In `describe("hostIcalFeedFailingEmail")` use a fixed `const NOW = new Date("2026-12-16T12:00:00Z");`
  passed as the third argument in every new or rewritten case.
- Rewrite "keeps the failing wording for a failing feed that is also degraded" as
  "keeps the failing wording for a failing feed degraded for less than 24 hours":
  `{ ...feedCtx, degradedSince: "2026-12-16T08:00:00Z" }` (failingSince 2026-12-14), `NOW`:
  subject `A calendar for Unit <A> has not synced for 24 hours`, text contains
  `since 2026-12-14 10:00 UTC`.
- Add "uses the degraded wording when a fetch fails on a feed degraded for 24 hours":
  `{ ...feedCtx, consecutiveFailures: 1, failingSince: "2026-12-16T11:50:00Z", degradedSince:
"2026-12-15T08:30:00Z" }`, `NOW`: subject
  `Some events in a calendar for Unit <A> could not be read for 24 hours`, text contains
  `could not be read since 2026-12-15 08:30 UTC`, and text does NOT contain `has not synced` nor
  `2026-12-16 11:50`. (Fails today: today's code picks the failing wording.)
- Add "uses the failing wording for a feed that has not synced for 24 hours and is not degraded"
  if not already covered by the first case (it is: keep the first case, with `NOW` added).
- Add "says the external calendar for a feed from Other" covering both wordings:
  `{ ...feedCtx, source: "other" }` text contains `The external calendar (www.airbnb.com)` and not
  `an external`; `{ ...feedCtx, source: "other", consecutiveFailures: 0, degradedSince:
"2026-12-15T08:30:00Z" }` text contains `Some events in the external calendar` and not
  `an external`. Also an unknown source (`source: "ics"`) gives `The external calendar`.
- Existing degraded-without-failures case stays as is (add `NOW`).

### 11. Unit test: `parse-feed.unit.test.ts`

- Add "counts an event that throws before its UID is read as noUid": build a calendar text with
  two recent VEVENTs (one valid with `UID:ok`, one with `UID:boom`, both `DTSTART;VALUE=DATE`
  after `LISBON.today`). Use `vi.spyOn(ICAL.Component.prototype, "hasProperty")` (import `ICAL`
  from `"ical.js"` and `vi` from `"vitest"`) with an implementation that throws when
  `this.getFirstPropertyValue("uid") === "boom"` and otherwise calls the original; restore it in
  `finally` (or `afterEach(() => vi.restoreAllMocks())`). Expect `result.ok`, events `[ok]`,
  `skipped` equal to `{ ...NONE, noUid: 1 }` and `invalidUids` `[]`. (Fails today:
  `{ ...NONE, invalid: 1 }`.)
- If an existing test already asserts `invalid` for a throw-before-UID path, update it to `noUid`
  (none is expected: current `invalid` cases read the UID first).

### 12. Feature docs

- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: in the failing calendar
  email part, state the wording rule (degraded wording when `degraded_since` is set and 24 hours
  old, or the feed has no failures; failing wording otherwise), that `hostIcalFeedFailingEmail`
  takes an optional `now`, and that source "other" reads "the external calendar".
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: where skip counts are described,
  note that an event whose reading throws before its UID is read counts as `noUid` (so the feed is
  marked degraded).
- No new doc, so no new `docs/conditional-docs.md` entry beyond the one in step 5.

### 13. Prove the check works on tracked files only

- `yarn check:em-dash` exits 0 on the branch.
- After `yarn turbo run build --filter=./apps/guest-communication-agent` (which writes `.next/`
  with em-dashes in bundled code), `yarn check:em-dash` still exits 0.
- Negative check, then clean up: `printf 'x \xe2\x80\x94 y\n' > em-dash-probe.txt && git add
em-dash-probe.txt && (yarn check:em-dash; echo "exit=$?")` must print the match and `exit=1`;
  then `git rm -f --cached em-dash-probe.txt && rm -f em-dash-probe.txt` and confirm `git status`
  shows no probe file. Never commit the probe.

### 14. Run the Validation Commands

- Run every command below; all must pass.

## Test Coverage

- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts` (Vitest unit): "uses the
  degraded wording when a fetch fails on a feed degraded for 24 hours" catches the false "has not
  synced for 24 hours" email on a recently synced degraded feed; the rewritten "failing feed
  degraded for less than 24 hours" case pins that the failing wording stays when only the sync
  outage is 24 hours old; "says the external calendar for a feed from Other" catches "the an
  external calendar" in both wordings. Nothing catches either today (the existing case asserts the
  old, wrong wording).
- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts` (Vitest unit): "counts an
  event that throws before its UID is read as noUid" catches the event being counted `invalid`
  with no UID, which never marks the feed degraded.
- `scripts/check-no-em-dash.sh`: no automated test layer exists for root shell scripts (the
  profile's layers are Vitest, jsdom and pgTAP); it is proven by step 13 (passes after a build,
  fails on a tracked probe file) and then runs on every commit (lefthook) and in CI.
- Comment move in `emails.ts` and the doc/profile edits: no test needed, no behaviour change.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn check:em-dash` - the new gate: no tracked file contains U+2014 (also proves the script runs).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new `now` parameter and test changes typecheck.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - ESLint on the changed source and tests.
- `yarn prettier --check .` - formatting of every changed file (`package.json`, `lefthook.yml`, `ci.yml`, markdown, TS).
- `yarn knip` - no dead code or unused exports introduced.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the new and rewritten unit tests pass, the degraded-email integration test still passes (or skips without a local stack).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the agent still builds.
- `yarn check:em-dash` - run again after the build: still exit 0 although `.next/` now holds em-dashes, which is the point of the chore.

## Notes

- Do not write the U+2014 character anywhere (code, tests, specs, docs, commit messages). In the
  script and the probe use the bytes `\xe2\x80\x94`.
- `git grep` is used instead of `git ls-files -z | xargs -0 grep -nP "\x{2014}"`: it scans only
  tracked files too, needs no PCRE (macOS system grep has no `-P`), and its exit status is
  unambiguous (xargs turns "no match" into 123).
- No `supabase/` change: `record_ical_fetch_failure` already queues for either reason; only the
  email text was wrong. No database tests needed.
- The email's `now` defaults to `new Date()` at send time; an outbox retry hours later can only
  move a feed further past 24 hours degraded, never back.
- Commits: `chore: add tracked-files em-dash check` (root, no scope);
  `fix(guest-communication-agent): ...` for steps 6 to 12. No `Co-Authored-By` line.
- No UI change, no E2E (profile: none), no browser review.
