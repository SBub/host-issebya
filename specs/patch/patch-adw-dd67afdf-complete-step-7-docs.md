# Patch: Complete spec step 7 docs (no closed status, members refused on their own units)

## Metadata

adw_id: `dd67afdf`
review_change_request: `Issue #1: Spec step 7 (Docs) is only partly done: only docs/design/multi-tenant.md was updated. supabase/app_docs/guest-conversation-agent-rls.md, apps/web/app_docs/login.md and docs/conditional-docs.md still describe the closed status and the reopen that migration 20261214094327 removes, and do not mention the member refusal, own_unit_chat.test.sql, isOwnUnit or stayChatView. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-22-adw-dd67afdf-sdlc_planner-host-self-chat-remove-closed-status.md`
**Issue:** Three docs named by spec step 7 are unchanged on the branch. They still list `closed` as a conversation status, say a guest cannot post into a `closed` conversation, document `private.reopen_closed_conversation` and the reopen in `ensure_conversation`, describe closed and reopen tests, and do not mention migration `20261214094327_hosts_no_self_chat_drop_closed_status.sql`, the member refusal (42501 "a host cannot chat on their own property"), `own_unit_chat.test.sql`, "This is your property", `isOwnUnit` or `stayChatView`.
**Solution:** Docs-only edits to bring the three files in line with the migration and the web code already on the branch. No code, SQL or test change.

## Files to Modify

Use these files to implement the patch:

- `supabase/app_docs/guest-conversation-agent-rls.md`
- `apps/web/app_docs/login.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `supabase/app_docs/guest-conversation-agent-rls.md`

- Migration list (around line 33-34): reword the `20261214081135` bullet to "chat availability per unit, the reply trigger and reopening a closed conversation (issue #19, the reopen was removed by `20261214094327`, see below)". Append a new bullet: `supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql`: hosts cannot chat on their own units; no `closed` status (issue #22, see below).
- Line 54: `status` is `open` (default), `waiting_for_host` or `human` (drop `closed`). One thread per guest per property, kept forever.
- Policy table, `message` row (line 140): Guest cell becomes "select own conversations; insert `role = 'guest'` into an own conversation (any status), `reply_to_message_id` null, `read_at` null, `created_at = now()`". Re-pad the table so prettier passes (or run `yarn prettier --write` on the file).
- Policy table, `conversation` row: Guest cell becomes "select own; insert own with `status = 'open'`, a unit with chat available, not in a tenant the caller is a member of".
- Line 152: replace "A guest cannot post into a `closed` conversation." with "A guest posts into their own conversation whatever its status (there is no `closed` status, migration `20261214094327`)."
- Bullet on `conversation_insert_guest` (after line 152): add "and, since migration `20261214094327`, `tenant_id not in (select private.member_tenant_ids())`, so a member cannot open a guest conversation on their own tenant's units through a direct PostgREST insert".
- Section at lines 214-241: rename the heading to "Chat availability and reply rule (migration 20261214081135)" and delete the "Reopen a closed conversation (item 9)" bullet. Add a new section right after it:

  ```md
  ## Hosts never chat on their own units, no closed status (migration 20261214094327)

  `supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql` (issue #22):

  - A member (owner or staff) of a tenant cannot open a guest conversation on that tenant's units.
    `public.ensure_conversation` raises 42501 "a host cannot chat on their own property" when the
    unit's tenant is in `private.member_tenant_ids()`. The check comes after the guest row check
    (a member without a guest row still gets P0002) and before the chat availability check.
    `conversation_insert_guest` adds `tenant_id not in (select private.member_tenant_ids())`, so a
    direct insert cannot bypass it. A host still chats as a guest on other tenants' units.
  - The status set is `open`, `waiting_for_host`, `human`: one thread per guest per property, kept
    forever. Existing `closed` rows became `open`, `conversation_status_check` was recreated,
    `message_insert_guest` no longer checks the status, `ensure_conversation` no longer reopens
    and `private.reopen_closed_conversation` was dropped.
  ```

- Tests section: line 286 (`message.test.sql`), replace "a guest insert into a `closed` conversation is refused" with "`closed` is refused by the status CHECK and a guest posts into a `human` thread". Line 307: replace "(reopening a `closed` conversation while `human` and `waiting_for_host` stay)" with "(`human` and `waiting_for_host` stay as they are)". Add a paragraph: "Migration `20261214094327` adds `own_unit_chat.test.sql`: an owner and a staff member are refused (42501) through `ensure_conversation` and a direct insert on their own tenant's unit and no row is created; staff of tenant A and the owner of tenant B open a conversation on the other tenant's unit. Adapted files: `conversation.test.sql` and `message.test.sql` (`closed` refused by the CHECK), `ensure_conversation.test.sql` (`closed` refused, `private.reopen_closed_conversation` gone, `human` and `waiting_for_host` kept)." Keep the wording faithful to `supabase/tests/own_unit_chat.test.sql` (read it before writing).

### Step 2: Update `apps/web/app_docs/login.md`

- Lines 145-147: change the `ensure_conversation` bullet to "`ensure_conversation` refuses a unit without chat available with 42501 \"chat is not available for this unit\"." (drop the reopen clause).
- Add after the bullets a paragraph: `supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql` (issue #22) changes `ensure_conversation` again: it no longer reopens (there is no `closed` status) and refuses a member (owner or staff) of the unit's tenant with 42501 "a host cannot chat on their own property". `/stay/<unitId>` checks `isOwnUnit` (`src/lib/profiles.ts`: the caller can select the unit through RLS, which only members can) and skips the guest reads for a member; `stayChatView` (`src/lib/stay-view.ts`) picks `own`, `none`, `thread` or `start`, and `own` shows "This is your property" (`OWN_PROPERTY_TEXT`) instead of the chat. `startChat` redirects back to the page on that 42501.
- Line 149: replace "the reopen function" with "the member refusal".

### Step 3: Update `docs/conditional-docs.md`

- Line 59: "When changing the reply trigger, the conversation status set or who may open a conversation (members refused on their own units)".
- The `apps/web/app_docs/login.md` line under `## supabase`: add `20261214094327_hosts_no_self_chat_drop_closed_status.sql` to the migrations list (e.g. "migrations `20261213161036_web_login_functions.sql`, `20261214081135_host_profiles_chat_opt_in.sql` and `20261214094327_hosts_no_self_chat_drop_closed_status.sql`").

### Step 4: Format and check

- `yarn prettier --write supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/login.md docs/conditional-docs.md`.
- No em-dashes in any edited line.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - format passes.
- `grep -n "closed\|reopen" supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/login.md docs/conditional-docs.md` - only historical mentions remain (the migration list note and the new section saying `closed` and the reopen were removed).
- `grep -n "20261214094327\|own_unit_chat\|isOwnUnit\|stayChatView\|This is your property" supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/login.md docs/conditional-docs.md` - each term appears where Steps 1-3 put it.
- `grep -rn "$(printf '\xe2\x80\x94')" supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/login.md docs/conditional-docs.md specs/patch/patch-adw-dd67afdf-complete-step-7-docs.md` - no output (no em-dashes).

## Patch Scope

**Lines of code to change:** ~50 lines of markdown across 3 files
**Risk level:** low
**Testing required:** Docs only: `yarn prettier --check .` and the grep checks above; no code, SQL or test files change.
