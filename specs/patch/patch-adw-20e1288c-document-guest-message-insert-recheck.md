# Patch: Document the guest message insert recheck and the startChat 42501 match

## Metadata

adw_id: `20e1288c`
review_change_request: `Issue #1: Spec step 7 (Documentation) is not implemented. The branch diff against origin/develop touches no docs. supabase/app_docs/guest-conversation-agent-rls.md still describes the message guest insert without the new conditions and has no #24 note next to the #22 note (around line 257). apps/web/app_docs/login.md still says startChat redirects on the specific 42501 messages (lines 41 and 145-155) and does not say it now matches any 42501 by code. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-24-adw-20e1288c-sdlc_planner-guest-message-insert-recheck-chat-rules.md`
**Issue:** Step 7 of the spec (Documentation) was skipped. `supabase/app_docs/guest-conversation-agent-rls.md` still describes `message_insert_guest` as "insert `role = 'guest'` into an own conversation (any status)" with no chat availability or membership condition, and has no note for migration `20261214122144_guest_message_insert_rechecks_chat.sql` (issue #24). `apps/web/app_docs/login.md` still says `startChat` redirects on the two specific 42501 message texts, while `apps/web/src/app/stay/[unitId]/actions.ts` now matches any 42501 by code.
**Solution:** Docs-only edits to the two existing feature docs. No code, migration or test change. No new doc file, so `docs/conditional-docs.md` is unchanged. No em-dashes.

## Files to Modify

- `supabase/app_docs/guest-conversation-agent-rls.md`
- `apps/web/app_docs/login.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update the `message` row of the policy table in `supabase/app_docs/guest-conversation-agent-rls.md` (line 143)

- In the guest column, change `insert `role = 'guest'` into an own conversation (any status)` to `insert `role = 'guest'`into an own conversation (any status) while`unit_chat_available` holds for the conversation's unit (not null) and the caller is not a member of its tenant`, keeping the rest of the cell (`reply_to_message_id` null, `read_at` null, `created_at = now()`).
- Re-pad the table columns so `yarn prettier --check .` passes (run `yarn prettier --write supabase/app_docs/guest-conversation-agent-rls.md` to realign).

### Step 2: Add the #24 migration to the migration list and a #24 section in the same file

- In the migration list (after the `20261214094327` bullet, around line 37), add: `- `supabase/migrations/20261214122144_guest_message_insert_rechecks_chat.sql`: the guest message insert re-checks chat availability and membership (issue #24, see below).`
- After the "Hosts never chat on their own units, no closed status (migration 20261214094327)" section (ends around line 258, before `## Tests`), add a section `## Guest message insert re-checks chat (migration 20261214122144)` stating, from the migration header:
  - `supabase/migrations/20261214122144_guest_message_insert_rechecks_chat.sql` (issue #24) recreates `message_insert_guest`: besides the earlier conditions, the conversation's `property_unit_id` must be not null and `public.unit_chat_available` must hold for it, and `tenant_id not in (select private.member_tenant_ids())`.
  - So a guest can no longer post into an existing thread after chat is turned off, the plan drops to `free`, the unit is deleted (null unit) or the guest becomes a member of the tenant. Reading old messages is unchanged.
  - Both helpers are security definer and read no table whose policy reads `message`, so there is no recursion.
- Optionally add one bullet under the Tests list for `guest_message_chat_rules.test.sql` (chat off, free plan, deleted unit and new staff membership refuse the guest insert; reads still work), next to the `message.test.sql` bullet.

### Step 3: Update `startChat` in `apps/web/app_docs/login.md`

- Line 41 to 43: replace "when `ensure_conversation` answers 42501 "chat is not available for this unit" (chat turned off meanwhile) it returns to the page, which then shows no chat." with "when `ensure_conversation` answers any 42501 (matched by code, not by message text: chat not available for the unit, or the caller is a member of its tenant) it redirects back to the stay page, which reads the unit again and shows no chat or "This is your property"."
- Lines 154 to 155: replace "`startChat` redirects back to the page on that 42501." with "`startChat` redirects back to the stay page on any 42501 from `ensure_conversation`, matched by code and not by message text (issue #24), so a reworded or new 42501 refusal needs no web change."
- Run `yarn prettier --write apps/web/app_docs/login.md` to rewrap.

### Step 4: Check for em-dashes

- `LC_ALL=C grep -n $'\xe2\x80\x94' supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/login.md` returns nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting of the edited markdown.
- `yarn knip` - unchanged, no unused files.
- `yarn turbo run lint --filter=./apps/web` - unaffected, confirms nothing else moved.
- `git diff --stat origin/develop -- supabase/app_docs apps/web/app_docs` - both docs now appear in the branch diff.
- `grep -n "20261214122144" supabase/app_docs/guest-conversation-agent-rls.md && grep -n "matched by code" apps/web/app_docs/login.md` - both new statements are present.

## Patch Scope

**Lines of code to change:** about 20 lines of markdown, no code
**Risk level:** low
**Testing required:** formatting check only; no code, migration or test changes, so pgTAP and Vitest results from the implementation stand.
