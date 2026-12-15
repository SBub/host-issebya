# Patch: Complete spec step 7 docs (kb event ids per save and per sweep hour)

## Metadata

adw_id: `c2816ad8`
review_change_request: `Issue #1: Spec step 7 (Documentation) is not implemented. None of its three files appear in git diff origin/develop. tenant-agent-kb-search.md still describes the id kb-<id>-<content_hash> and says the sweeper re-sends "the event the dashboard would have sent. Inngest drops a duplicate"; it lacks the sweep-hour step, the newest-first order, the new tests, the manual check and the spec link. guest-conversation-agent-rls.md does not say stale_kb_documents lists the newest edit first or name migration 20261215115400_stale_kb_documents_newest_first.sql. docs/conditional-docs.md lacks the condition on Inngest's event dedupe. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md`
**Issue:** The three documentation files named by spec step 7 are unchanged on the branch. The
feature doc contradicts the code on exactly the property the issue fixed: it says the event id is
`kb-<id>-<content_hash>` and that the sweeper re-sends the dashboard's event so Inngest drops a
duplicate. The RLS doc and the docs index do not reflect the newest-first order or the dedupe
condition.
**Solution:** Docs-only edits to bring the three files in line with the code, migration and tests
already on the branch (`apps/web/src/lib/kb-events.ts`, `src/tenant-agent/kb-events.ts`,
`src/tenant-agent/kb-sweeper.ts`, `supabase/migrations/20261215115400_stale_kb_documents_newest_first.sql`,
`supabase/tests/kb_embedding.test.sql`). No code, SQL or test change. No em-dashes.

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md`
- `supabase/app_docs/guest-conversation-agent-rls.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update the Flow section of `tenant-agent-kb-search.md`

- Under `**Specifications:**`, append the bullet
  `` - `specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md` ``.
- Web save bullet (line 20 to 24): the id becomes `kb-<id>-<content_hash>-<updated_at digits>`
  (`updated_at` of the saved row exactly as PostgREST returned it, digits only, never parsed into a
  `Date`). The database bumps `updated_at` on every save, so a reverted edit (text changed back to
  an earlier hash) gets a new id, while a retried send of one save keeps its id. Replace "The name
  and id rule are duplicated in `src/tenant-agent/kb-events.ts`; change both together." with: the
  event name and data shape are shared with `src/tenant-agent/kb-events.ts` (change both
  together); the two ids intentionally differ.
- Sweeper bullet (line 35 to 38): rewrite as: cron `0 * * * *`; step `sweep-hour` (memoized, so a
  replay builds the same ids) gives the UTC hour as `YYYYMMDDHH` (`sweepHourUtc`); step
  `find-stale` (service role `stale_kb_documents`, ids, tenant and hash only, newest edit first so
  rows that keep failing cannot starve new ones); then `resend-kb-changed` sends each stale entry
  with id `kb-<id>-<content_hash>-sweep-<YYYYMMDDHH>` (`kbSweepEventId`). A lost event or a failed
  run is retried at the next sweep. Keep "After the migration it also backfills every existing
  row." Delete "re-sends exactly the event the dashboard would have sent" and "Inngest drops a
  duplicate".
- Add a short paragraph or bullet after the sweeper bullet, "Why the ids change": Inngest drops an
  event whose id it has seen in the last 24 hours. With one id per content hash, a run that failed
  its retries blocked the sweeper's re-send for 24 hours, and a reverted edit was dropped. Now the
  web id changes per save and the sweeper id per hour. A duplicate costs no model call: `embed`
  ends at `up_to_date` when `embedded_hash = content_hash`.

### Step 2: Update the Tests section of `tenant-agent-kb-search.md`

- `embed-kb-entry` bullet: add "a duplicate `kb/changed` event makes no model call".
- Replace `kb-sweeper: a lost event is repaired with the same id.` with: `kb-sweeper`: each stale
  entry is re-sent with an id of its own for the sweep hour; a still stale entry is retried at the
  next hour with a new id; the same hour keeps the same id; `sweepHourUtc` is the UTC hour as
  `YYYYMMDDHH`.
- Web bullet: `kb-events.unit.test.ts` sends the `kb-<id>-<content_hash>-<updated_at digits>` id,
  the same id when one save is sent twice, and a new id for a reverted edit;
  `actions.unit.test.ts` passes the saved row's `updated_at`.
- pgTAP bullet: `kb_embedding.test.sql` also checks that `stale_kb_documents` lists the newest edit
  first.
- Add a second manual check: set an invalid OpenRouter key, save an entry, let `embed-kb-entry`
  fail its retries, restore the key, invoke `kb-embedding-sweeper` from the Inngest dev UI: the
  entry is embedded within that sweep (`embedded_hash = content_hash`), not after 24 hours.

### Step 3: Update `supabase/app_docs/guest-conversation-agent-rls.md`

- In the bullet at line 356, after `` `public.stale_kb_documents(max_rows default 100)` (ids, tenant
and hash; at most 500) ``, state that it lists the newest edit first (`order by updated_at desc,
id`, migration `20261215115400_stale_kb_documents_newest_first.sql`, issue #48) so entries that
  keep failing cannot starve new edits. Keep the `kb_document_tenant` part of the bullet unchanged.

### Step 4: Update `docs/conditional-docs.md`

- In the `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md` entry, append a fourth
  condition after "When changing who may write `kb_document` columns":
  `    - When changing a \`kb/changed\` event id or anything that relies on Inngest's event dedupe`.

### Step 5: Format

- Run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md supabase/app_docs/guest-conversation-agent-rls.md docs/conditional-docs.md`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting of the three docs and this patch plan.
- `grep -n "Inngest drops a duplicate\|the event the dashboard would have sent\|kb-<id>-<content_hash>\`" apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md` - prints nothing (old scheme gone).
- `grep -n "sweep-<YYYYMMDDHH>\|updated_at digits\|sweep-hour\|issue-48-adw-c2816ad8" apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md && grep -n "20261215115400" supabase/app_docs/guest-conversation-agent-rls.md && grep -n "Inngest's event dedupe" docs/conditional-docs.md` - each prints at least one line.
- `grep -rn $'\u2014' apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md supabase/app_docs/guest-conversation-agent-rls.md docs/conditional-docs.md specs/patch/patch-adw-c2816ad8-complete-step-7-docs.md` - prints nothing (no em-dashes).
- `yarn knip` - unchanged (docs only; confirms nothing else moved).

## Patch Scope

**Lines of code to change:** about 40 lines of Markdown across three docs, no code
**Risk level:** low
**Testing required:** prettier check, grep checks for the removed and added wording, em-dash grep;
no code or SQL changed, so unit, build and pgTAP results from the branch stand.
