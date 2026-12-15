# Bug: KB sweeper: event ids must not be blocked by Inngest's 24h dedupe

## Metadata

issue_number: `48`
adw_id: `c2816ad8`
issue_json: `{"number":48,"title":"KB sweeper: event ids must not be blocked by Inngest's 24h dedupe"}`

## Bug Description

Inngest drops any event whose `id` it has already seen in the last 24 hours. Both senders of
`kb/changed` use the same id, `kb-<kb_document_id>-<content_hash>`:

- the dashboard (`apps/web/src/lib/kb-events.ts`, `notifyKbChanged`) after a create or a saved
  update;
- the hourly `kb-embedding-sweeper` (`apps/guest-communication-agent/src/tenant-agent/kb-sweeper.ts`),
  which re-sends the event of every entry whose `embedded_hash` lags its `content_hash`.

Two holes follow:

1. **Failed embed run.** The dashboard sends `kb-<id>-<hash>`, `embed-kb-entry` fails through all
   its retries (embedding model down, invalid OpenRouter key). Every hourly re-send carries the same
   id, so Inngest drops it for 24 hours. Expected: the next hourly sweep retries. Actual: the entry
   stays unembedded for up to a day.
2. **Reverted edit.** Text A (id `kb-<id>-hA`), then B (`kb-<id>-hB`), then A again within 24 hours
   produces `kb-<id>-hA` a second time. It is dropped, so the row shows A's text but keeps B's
   embedding. The sweeper re-sends `kb-<id>-hA` too, also dropped. Expected: the third save is
   embedded right away. Actual: wrong embedding for up to about 24 hours.

A third, related weakness: `public.stale_kb_documents` orders by `updated_at, id` (oldest first,
limit 100), so 100 entries that always fail would be re-sent every hour and starve every newer
stale entry.

## Problem Statement

Event ids that are meant to deduplicate one logical send also block legitimate retries: the
sweeper's retry and a save that returns to an earlier text both reuse an id inside Inngest's
24 hour window. The stale query can also be monopolized by permanently failing rows.

## Solution Statement

Give every send an id that is unique to that send attempt, and rely on the embedding function, not
on Inngest's event dedupe, to make duplicates harmless:

- **Dashboard id**: `kb-<id>-<content_hash>-<save version>`, where the save version is the digits
  of the saved row's `updated_at`, taken from the exact string PostgREST returned (no JS `Date`
  round trip). `updated_at` is bumped by the `kb_document_set_updated_at` trigger on every save, so
  a reverted edit gets a new id; a retried send of the same save keeps the same id. Example:
  `2026-12-15T10:00:00.123456+00:00` gives `202612151000001234560000`.
- **Sweeper id**: `kb-<id>-<content_hash>-sweep-<YYYYMMDDHH>` (UTC hour of the sweep). Two sends in
  the same hour are still deduped; the next hour's sweep gets a new id and retries.
- The two senders no longer share an id rule, only the event name. Duplicates (dashboard send plus
  sweep, or a save that did not change the text) stay harmless: `embed-kb-entry` has concurrency 1
  per `kb_document_id` and its `embed` step returns `up_to_date` without a model call when
  `embedded_hash = content_hash`. A unit test proves a duplicate makes no model call.
- **Stale order**: a new migration redefines `stale_kb_documents` to order by `updated_at desc, id`
  (newest edits first). A newly stale entry always outranks older ones, so old, permanently failing
  rows can never block a fresh save. Chosen over "skip recently failed rows" because there is no
  failure column to filter on, and adding one is not surgical.
- `guest-reply-sweeper` keeps `msg-<message_id>`, with a comment saying why the 24 hour window is
  acceptable there.

## Steps to Reproduce

1. Local stack running, agent and web dev servers up with an invalid OpenRouter key in
   `apps/guest-communication-agent/.env.development` (manual only; ADW never starts these servers).
2. Save a knowledge base entry on the dashboard. `embed-kb-entry` fails through its 3 retries.
3. Restore the key and invoke `kb-embedding-sweeper` from the Inngest dev UI. The sweeper sends
   `kb-<id>-<hash>`, the same id as step 2. Inngest drops it: no `embed-kb-entry` run starts, the
   entry stays stale.
4. Reverted edit: save text A, wait for embedding, save B, wait, save A again. The third event
   (`kb-<id>-hA`) is dropped; `embedded_hash` stays B's hash while the text is A.

In code, without running anything: `sweepStaleKbDocuments` in
`tests/tenant-agent/kb-sweeper.unit.test.ts` asserts the sweeper id equals the dashboard id
(`kb-<id>-<hash>`), and `kbChangedEventId(id, hash)` is a pure function of id and hash, so the
same row in two different hours and the A, B, A save both produce identical ids.

## Root Cause Analysis

The id rule `kb-<id>-<content_hash>` was designed so the sweeper's repair send would be dropped
when the dashboard send had already arrived (`kb-sweeper.ts` header comment, the LANDMINE comments
in both `kb-events.ts` files). That treats "Inngest received this id" as "this text is embedded",
which is false when the run failed, and it makes the id a function of the text only, so returning
to an earlier text collides with an id still inside the 24 hour window. The real idempotency
guarantee already lives in `embed-kb-entry` (concurrency 1 per entry, the `up_to_date` check, the
compare-and-set save), so the event id only needs to dedupe a retried send of one attempt, not
every attempt for the same text. Separately, `stale_kb_documents` was written oldest first, which
lets the first 100 permanently failing rows fill every sweep.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md` - repository conventions (Yarn only, Conventional Commits, no
  em-dashes).
- `.adw/project.md` - commands, Protected rules (never edit an applied migration, local Supabase
  only).
- `docs/conditional-docs.md` - index; the `tenant-agent-kb-search.md` and
  `guest-conversation-agent-rls.md` entries apply.
- `docs/design/multi-tenant.md` - D2 (kb_document, `kb/changed` after each save).
- `apps/guest-communication-agent/AGENTS.md` - comment rules (landmines only, stated once, no
  changelog comments).
- `apps/web/AGENTS.md` - `@/` imports only, anon key only, `vi.mock` specifiers use `@/`.
- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md` - feature doc of the KB
  embedding flow; describes the id rule and the sweeper; gets the new scheme and the manual check.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - guest-reply sweeper
  doc (read for context; no change unless it states the id rule).
- `supabase/app_docs/guest-conversation-agent-rls.md` - documents `stale_kb_documents`; gets the
  new order.
- `apps/guest-communication-agent/src/tenant-agent/kb-events.ts` - `KB_CHANGED_EVENT` and
  `kbChangedEventId`; becomes the sweeper's id rule.
- `apps/guest-communication-agent/src/tenant-agent/kb-sweeper.ts` - builds the sweeper events.
- `apps/guest-communication-agent/src/tenant-agent/embed-kb-entry.ts` - concurrency and the
  `up_to_date` skip that make duplicates harmless (no code change expected).
- `apps/guest-communication-agent/src/tenant-agent/sweeper.ts` - `guest-reply-sweeper`; gets the
  explanatory comment only.
- `apps/guest-communication-agent/src/tenant-agent/events.ts` - `guestMessageEventId`
  (`msg-<message_id>`), unchanged; read for context.
- `apps/guest-communication-agent/tests/tenant-agent/kb-sweeper.unit.test.ts` - sweeper tests;
  currently asserts the old shared id.
- `apps/guest-communication-agent/tests/tenant-agent/embed-kb-entry.unit.test.ts` - embedding tests;
  gets the explicit duplicate test.
- `apps/web/src/lib/kb-events.ts` - dashboard id rule (`notifyKbChanged`).
- `apps/web/src/lib/kb-events.unit.test.ts` - dashboard id tests.
- `apps/web/src/lib/host-content.ts` - `createKbEntry` selects `id, content_hash` after insert;
  must also return `updated_at`. `updateKbEntry` already returns `KB_SAVED_COLUMNS` with
  `updated_at`.
- `apps/web/src/app/dashboard/kb/actions.ts` - passes the saved row to `notifyKbChanged`.
- `apps/web/src/app/dashboard/kb/actions.unit.test.ts` - asserts the `notifyKbChanged` arguments
  and the insert's selected columns.
- `supabase/migrations/20261215094411_kb_embeddings_match_kb.sql` - current
  `stale_kb_documents` (applied; never edit it).
- `supabase/tests/kb_embedding.test.sql` - pgTAP tests of `stale_kb_documents`; gets the order
  test.

### New Files

- `supabase/migrations/<timestamp>_stale_kb_documents_newest_first.sql` - created with
  `yarn supabase migration new stale_kb_documents_newest_first`; redefines `stale_kb_documents`
  with the newest-first order.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Migration: newest stale entries first

- Run `yarn supabase migration new stale_kb_documents_newest_first` and fill the new file:
  - Header comment: issue #48; the sweeper re-sends at most 100 stale entries per hour, newest
    edit first, so entries that always fail (they only get older) can never block a fresh save;
    an older stale entry waits only while 100 newer ones are stale.
  - `create or replace function public.stale_kb_documents(max_rows integer default 100)` with the
    same signature, return table, `language sql stable security invoker set search_path = ''`, the
    same `where k.content_hash is distinct from k.embedded_hash` and `limit least(greatest(...,
0), 500)`, but `order by k.updated_at desc, k.id`.
  - Update `comment on function public.stale_kb_documents(integer)` to mention the order.
  - Repeat `revoke all ... from public, anon, authenticated;` and
    `grant execute ... to service_role;` (create or replace keeps privileges, but stating them
    keeps the migration self-evident).
- Do not touch `20261215094411_kb_embeddings_match_kb.sql`.

### 2. pgTAP: the order is newest first

- In `supabase/tests/kb_embedding.test.sql`, under "Service role reads", insert (as the
  unauthenticated superuser, like the existing setup inserts) two never-embedded rows of tenant A
  with explicit `updated_at`, for example `...e4` at `'2001-01-01 00:00:00+00'` and `...e5` at
  `'2002-01-01 00:00:00+00'` (an insert keeps the given `updated_at`; the moddatetime trigger is
  update-only). Place the insert so it does not change any earlier assertion (none counts rows).
- Add one assertion, for example
  `results_eq($$select s.id from public.stale_kb_documents() with ordinality as s(id, tenant_id, content_hash, n) where s.id in ('...e4', '...e5') order by s.n$$, $$values ('...e5'::uuid), ('...e4'::uuid)$$, 'stale_kb_documents lists the newest edit first')`.
- Bump `select plan(31)` to `plan(32)`. Update the file's header comment if it describes the order.

### 3. Agent: sweeper event id per sweep hour

- `apps/guest-communication-agent/src/tenant-agent/kb-events.ts`:
  - Replace `kbChangedEventId` with `kbSweepEventId(kbDocumentId, contentHash, sweepHour)`
    returning `kb-<id>-<hash>-sweep-<sweepHour>`, and add `sweepHourUtc(at: Date): string`
    returning `YYYYMMDDHH` in UTC (for example `at.toISOString().slice(0, 13).replace(/\D/g, "")`).
  - Rewrite the comments: the event name is shared with `apps/web/src/lib/kb-events.ts` (change
    both together); the ids are deliberately different. Next to the id rule state the scheme and
    the landmine once: Inngest drops an id seen in the last 24 hours, so an id must change for
    every attempt that should run; one id per entry, text and sweep hour lets the next hour retry a
    failed run; duplicates are made harmless by `embed-kb-entry` (concurrency 1 per entry and the
    `up_to_date` skip), not by the id.
  - Remove the now-unused `kbChangedEventId` export (knip).
- `apps/guest-communication-agent/src/tenant-agent/kb-sweeper.ts`:
  - `sweepStaleKbDocuments` takes `sweepHour: string` and builds ids with `kbSweepEventId`.
  - In `kbEmbeddingSweeperFunction`, get the hour from a memoized step so replays agree:
    `const sweepHour = await step.run("sweep-hour", () => sweepHourUtc(new Date()));`, then pass
    it. Step order: `sweep-hour`, `find-stale`, `resend-kb-changed`.
  - Rewrite the header comment: the sweeper re-sends each stale entry with an id of its own per
    hour (not the dashboard's), so a failed run is retried at the next sweep instead of after
    Inngest's 24 hour dedupe window; `stale_kb_documents` returns newest edits first.

### 4. Agent: explain the guest-reply sweeper's window

- In `apps/guest-communication-agent/src/tenant-agent/sweeper.ts`, add a short comment at
  `toGuestMessageEvent` (or the header): `msg-<message_id>` is the same id as the original send on
  purpose; a failed run never needs a re-send because `guest-reply`'s `onFailure` writes a fallback
  reply, and `unanswered_guest_messages` only looks back 1 hour, so Inngest's 24 hour dedupe
  window cannot hide a message that still needs an answer. No code change.

### 5. Web: dashboard id changes per save

- `apps/web/src/lib/host-content.ts`: `createKbEntry` selects `id, content_hash, updated_at` and
  returns `updatedAt: data.updated_at` in `KbCreateResult` (`{ status: "created"; id;
contentHash; updatedAt }`). Keep the comment above `KB_SAVED_COLUMNS` accurate (hash and
  `updated_at` name the event).
- `apps/web/src/lib/kb-events.ts`:
  - `SavedKbEntry` becomes `{ id: string; contentHash: string; updatedAt: string }`.
  - `kbChangedEventId(id, contentHash, updatedAt)` returns
    `kb-<id>-<contentHash>-<updatedAt.replace(/\D/g, "")>`. Document the scheme next to
    `KB_CHANGED_EVENT`: `updatedAt` is the saved row's `updated_at` exactly as PostgREST returned
    it, digits only, never parsed into a `Date` (it would lose microseconds); the trigger bumps it on
    every save, so a reverted edit gets a new id and is not dropped by Inngest's 24 hour dedupe,
    while a retried send of one save keeps its id.
  - Rewrite the LANDMINE comment: the event name and data shape are shared with the agent's
    `kb-events.ts`; the sweeper uses its own id per hour, so the two ids intentionally differ.
  - Update the `notifyKbChanged` comment (the hourly sweeper re-sends with its own id).
- `apps/web/src/app/dashboard/kb/actions.ts`: pass `updatedAt: result.updatedAt` (create) and
  `updatedAt: result.row.updated_at` (update) to `notifyKbChanged`.

### 6. Unit tests

- `apps/guest-communication-agent/tests/tenant-agent/kb-sweeper.unit.test.ts`:
  - Replace the "same id as the dashboard" test: with `sweepHour: "2026121510"` the events are
    `kb-<id>-aaa111-sweep-2026121510` and `kb-<id>-bbb222-sweep-2026121510`, name
    `KB_CHANGED_EVENT`, data `{ kb_document_id }`.
  - Two sweeps in different hours (`sweepHourUtc(new Date("2026-12-15T10:59:59Z"))` vs
    `...T11:00:00Z`) produce different ids for the same stale row.
  - The same hour (`T10:00:00Z` and `T10:59:59.999Z`) gives the same id; `sweepHourUtc` of
    `2026-12-15T10:30:00Z` is `"2026121510"`, and a non-UTC input such as
    `2026-12-15T01:30:00+02:00` gives `"2026121423"`.
  - Keep "sends nothing when no entry is stale" and "carries ids only".
- `apps/guest-communication-agent/tests/tenant-agent/embed-kb-entry.unit.test.ts`: add "a duplicate
  kb/changed event makes no model call": run `runEmbedKbEntry` for `data`, expect `embedded`, run it
  again with a fresh `memoizingStep()` for the same `data`, expect
  `{ status: "skipped", reason: "up_to_date" }` and `embedText` called exactly once. Keep the
  existing `up_to_date` test.
- `apps/web/src/lib/kb-events.unit.test.ts`:
  - The shape test uses `updatedAt: "2026-12-15T10:00:00.123456+00:00"` and expects id
    `kb-00000000-0000-0000-0006-00000000000a-abc123-202612151000001234560000`.
  - Same save sent twice gives the same id.
  - Reverted edit: saves A (`hashA`, `updatedAt` t1), B (`hashB`, t2), A (`hashA`, t3) produce
    three different ids, and the third differs from the first.
  - Keep the swallow-and-log test.
- `apps/web/src/app/dashboard/kb/actions.unit.test.ts`: the create fake returns
  `{ id, content_hash: "hash-1", updated_at: "v1" }`, the insert's columns are
  `id, content_hash, updated_at`, and `notifyKbChanged` is called with `{ id, contentHash:
"hash-1", updatedAt: "v1" }`; the update test expects `{ id, contentHash: "hash-2", updatedAt:
"v2" }`.

### 7. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md`:
  - Flow: the web id is `kb-<id>-<content_hash>-<updated_at digits>`; the sweeper's is
    `kb-<id>-<content_hash>-sweep-<YYYYMMDDHH>` (UTC), with the `sweep-hour` step; why
    (Inngest's 24 hour dedupe blocks retries and reverted edits); duplicates cost no model call
    (`up_to_date`); `stale_kb_documents` is newest first so failing rows cannot starve new ones.
    Remove "re-sends exactly the event the dashboard would have sent" and "Inngest drops a
    duplicate".
  - Tests: list the new sweeper, duplicate and reverted-edit tests and the pgTAP order test.
  - Manual check: stop the embedding (invalid OpenRouter key), save an entry, let `embed-kb-entry`
    fail its retries, restore the key, invoke `kb-embedding-sweeper` from the Inngest dev UI: the
    entry is embedded within that sweep (`embedded_hash = content_hash`), not after 24 hours.
  - Add `specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md` under
    Specifications.
- `supabase/app_docs/guest-conversation-agent-rls.md`: the `stale_kb_documents` bullet says newest
  edit first (`updated_at desc, id`) and names the new migration.
- `docs/conditional-docs.md`: append to the `tenant-agent-kb-search.md` conditions "When changing a
  `kb/changed` event id or anything that relies on Inngest's event dedupe".
- No em-dashes anywhere (`grep -rn $'\xe2\x80\x94'` over the changed files prints nothing).

### 8. Browser coverage

- None. The change is to event ids, a server action's arguments and a database function; no page
  renders anything different. `apps/guest-communication-agent` is a webhook service and `apps/web`
  has no E2E, and nothing visible changes, so no screenshots are needed.

### 9. Run the Validation Commands

- Run every command below, in order, and fix anything that fails.

## Test Coverage

- Vitest unit, `apps/guest-communication-agent/tests/tenant-agent/kb-sweeper.unit.test.ts`: the
  same stale row swept in two different hours gets two different ids, and the same hour gives the
  same id. Fails today (the id ignores the sweep time), so it catches the "failed run blocked for
  24 hours" hole coming back.
- Vitest unit, `apps/web/src/lib/kb-events.unit.test.ts`: saves A, B, A produce a new id on the
  third save. Fails today (the id is a function of id and hash only), so it catches the reverted
  edit hole.
- Vitest unit, `apps/guest-communication-agent/tests/tenant-agent/embed-kb-entry.unit.test.ts`: a
  second run for the same, already embedded entry makes no `embedText` call. Passes today and
  guards the property the new ids rely on.
- pgTAP, `supabase/tests/kb_embedding.test.sql`: `stale_kb_documents` returns the newer of two
  stale rows first. Fails against the current migration (oldest first), so it catches the
  starvation order coming back.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

Before the fix (on the unchanged code), to see the bug: after writing the new tests from step 6,
`yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` fails on the
different-hours and reverted-edit tests, and `yarn supabase test db` fails on the newest-first
assertion. After the fix all of them pass.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of the new id helpers, `KbCreateResult` and `SavedKbEntry`.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and the plan.
- `yarn knip` - no unused export left behind (the removed `kbChangedEventId` in the agent).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - the unit tests above plus every existing test.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build.
- `yarn turbo run build` - unfiltered build, because `supabase/` changed.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies every migration, including the new one, to the local database only.
- `yarn supabase test db` - pgTAP, including the new order assertion and every isolation test.
- `grep -rn $'\xe2\x80\x94' apps/guest-communication-agent/src/tenant-agent apps/web/src/lib/kb-events.ts apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md supabase/app_docs/guest-conversation-agent-rls.md supabase/migrations supabase/tests/kb_embedding.test.sql specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md` - prints nothing (no em-dashes).

## Notes

- No new dependency.
- Why digits of `updated_at` and not epoch microseconds: PostgREST cannot select an expression
  such as `extract(epoch ...)` without a new computed column. The digits of the `updated_at` string
  PostgREST returns are just as unique per save (fixed-width date and time, Postgres trims
  trailing fraction zeros, the offset is constant for the server), need no migration and no
  `Date` parsing, and it is the same version string the dashboard already uses for optimistic
  locking.
- Every save, even one that leaves the text unchanged, now sends a new id and starts an
  `embed-kb-entry` run. It ends at `up_to_date` without a model call; this is the cost of not
  relying on the event dedupe and is accepted by the issue.
- A failed run also leaves the dashboard's own id in the 24 hour window; that no longer matters,
  because the sweeper's id differs from it and changes every hour.
- Commit scopes: `guest-communication-agent`, `web`, `db`, or no scope for the multi-workspace
  change, per the profile. No `Co-Authored-By` line (repository rule).
