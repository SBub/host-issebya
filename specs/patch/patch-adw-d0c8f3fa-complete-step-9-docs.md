# Patch: Document one conversation per unit, the Realtime reload and deleted-unit history (spec step 9)

## Metadata

adw_id: `d0c8f3fa`
review_change_request: `Issue #1: Step 9 (Documentation) of the spec is mostly unimplemented. Only docs/design/multi-tenant.md changed. Missing: the per-unit section, test file and wording in supabase/app_docs/guest-conversation-agent-rls.md; the ensure_conversation conflict target and /chats link in apps/web/app_docs/login.md; the lookup by unit, Realtime reload, /chats/[conversationId] history and error routing in apps/web/app_docs/guest-messages.md; the Accepted behavior note in apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md; the two conditions in docs/conditional-docs.md. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-44-adw-d0c8f3fa-sdlc_planner-one-conversation-per-unit.md`
**Issue:** Step 9 of the spec was only done for `docs/design/multi-tenant.md`. The supabase, web
and agent app docs and `docs/conditional-docs.md` still describe one thread per guest per
property and say nothing about migration `20261215104621_conversation_per_unit`,
`src/lib/thread-subscription.ts`, `/chats/[conversationId]` or the accepted "two quick messages,
two replies" behavior.
**Solution:** Docs only, no code change. Edit the five files below with facts taken from the code
already on this branch (`supabase/migrations/20261215104621_conversation_per_unit.sql`,
`supabase/tests/conversation_per_unit.test.sql`, `apps/web/src/lib/thread-subscription.ts`,
`apps/web/src/app/chats/page.tsx`, `apps/web/src/app/chats/[conversationId]/page.tsx`,
`apps/web/src/app/stay/[unitId]/page.tsx`). No em-dashes: use a plain hyphen, comma or colon.

## Files to Modify

- `supabase/app_docs/guest-conversation-agent-rls.md`
- `apps/web/app_docs/login.md`
- `apps/web/app_docs/guest-messages.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: supabase/app_docs/guest-conversation-agent-rls.md

- Specifications list (ends at line 16): append
  `` - `specs/issue-44-adw-d0c8f3fa-sdlc_planner-one-conversation-per-unit.md` `` and
  `` - `specs/patch/patch-adw-d0c8f3fa-complete-step-9-docs.md` ``.
- Line 66 to 67 (`conversation` bullet): "one thread between a guest and a host about one property"
  becomes "about one unit"; "One thread per guest per property, kept forever." becomes "One thread
  per guest per unit (UNIQUE `conversation_guest_id_property_unit_id_key`), kept forever;
  `property_id` stays for the composite foreign keys and the host inbox."
- Line 279: "one thread per guest per property, kept" becomes "one thread per guest per unit
  (since migration 20261215104621), kept".
- Insert a new section right before `## Tests` (after the kb_document embeddings section):

  ```md
  ## One conversation per guest per unit (migration 20261215104621_conversation_per_unit)

  `supabase/migrations/20261215104621_conversation_per_unit.sql` (issue #44, D2, D3):

  - Chat availability, the guest insert policies and the agent's facts all read
    `conversation.property_unit_id`, but the UNIQUE was per property, so a second unit of a
    property reused the first unit's thread.
  - `conversation_guest_id_property_id_key` is dropped and
    `conversation_guest_id_property_unit_id_key UNIQUE (guest_id, property_unit_id)` added.
    `property_id` stays (composite foreign keys, host inbox by property, existing indexes).
  - Null rule: nulls never collide in the UNIQUE, so a guest may hold several threads whose unit
    was deleted. That is fine: such a thread accepts no new message (`message_insert_guest`
    requires `unit_chat_available`), it is history only.
  - `private.assert_unique_unit_conversations()`: security invoker, revoked from `public`, `anon`
    and `authenticated`. Raises if any non-null `(guest_id, property_unit_id)` pair has more than
    one row; the migration calls it before swapping the constraint, so it refuses to apply until
    duplicates are merged by hand. A function so pgTAP can prove it fires.
  - `public.ensure_conversation(property_unit_id)`: `create or replace` with the same signature,
    security and checks; the insert now uses
    `on conflict on constraint conversation_guest_id_property_unit_id_key do nothing` (named,
    because the parameter name makes a column list ambiguous) and the final select is by
    `guest_id` and `property_unit_id`. Two racing first messages on one unit still open one thread.
  ```

- Tests section: after the paragraph on migration `20261215094411` (ends at line 454), add a
  paragraph: "Migration `20261215104621` adds `conversation_per_unit.test.sql`: same guest and unit
  give one conversation, two units of one property give two, another guest on the same unit gets
  their own, the `(guest_id, property_unit_id)` UNIQUE, and the duplicate guard raises. Adapted:
  `conversation.test.sql` and `ensure_conversation.test.sql` assert the new UNIQUE (another unit of
  the same property now returns a different conversation)."

### Step 2: apps/web/app_docs/login.md

- Specifications list (line 7): append
  `- specs/issue-44-adw-d0c8f3fa-sdlc_planner-one-conversation-per-unit.md`.
- `/chats` bullet (lines 35 to 38): after "each linking to its `/stay/<unitId>` page" add "; a thread
  whose unit was deleted shows "Unit no longer listed" as a link to `/chats/<conversationId>`, the
  read-only history (see `guest-messages.md`). A `get_public_unit` error goes through
  `failOnDbError`."
- Lines 137 to 139 (`ensure_conversation` bullet): "Opens or returns the caller's conversation with
  the unit's property; idempotent on the D2 UNIQUE `conversation (guest_id, property_id)`" becomes
  "Opens or returns the caller's conversation about that unit; idempotent on the D2 UNIQUE
  `conversation (guest_id, property_unit_id)` (migration 20261215104621)".

### Step 3: apps/web/app_docs/guest-messages.md

- Specifications list (line 6): append
  `- specs/issue-44-adw-d0c8f3fa-sdlc_planner-one-conversation-per-unit.md`.
- `chat-thread.tsx` bullet (lines 36 to 38): replace "It subscribes to INSERTs on `message` filtered
  by the conversation id." with "It subscribes through `subscribeToThread`
  (`src/lib/thread-subscription.ts`)."
- Add after that bullet a new bullet: `apps/web/src/lib/thread-subscription.ts` (issue #44):
  subscribes to INSERTs on `message` filtered by the conversation id and, on every `SUBSCRIBED`
  status (first join and each rejoin after a reconnect), reloads the conversation's messages with
  the browser client (`MESSAGE_COLUMNS`) and hands each row to the reducer's `received` action,
  which merges by id and `client_message_id`, so a row inserted between the server render and the
  join, or while disconnected, still shows. A reload error is ignored on the client: the next
  `SUBSCRIBED` or a page reload retries, and the server pages route auth errors. Returns the
  cleanup (removes the channel).
- `page.tsx` and `stay-view.ts` bullet (lines 42 to 44): add "The page finds the guest's thread by
  unit (`property_unit_id = unit.id` and the caller's `guest_id`), one thread per unit, so two units
  of one property show separate threads. An error on the conversation or message query goes
  through `failOnDbError` (an auth error redirects to session-expired)."
- New bullet: `apps/web/src/app/chats/[conversationId]/page.tsx` (issue #44): read-only history of
  a thread whose unit was deleted, under the `/chats` protected prefix. `isUuid` check (else 404),
  no session redirects to `/login?next=/chats/<id>`, no guest profile or no conversation with that
  `id` and the caller's `guest_id` is a 404; a conversation that still has a unit redirects to
  `/stay/<unitId>`; otherwise the messages render in `ChatThread` with `canSend={false}` and
  `CHAT_OFF_TEXT`. Both queries go through `failOnDbError`. `/stay/<deleted unit id>` stays a 404.

### Step 4: apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md

- Specifications list (line 9): append
  `` - `specs/issue-44-adw-d0c8f3fa-sdlc_planner-one-conversation-per-unit.md` ``.
- Flow, `load` sub-bullet: append "The facts come from the conversation's own
  `property_unit_id`, which since issue #44 is the unit of the page the guest wrote on (one thread
  per guest per unit); `agent-db.unit.test.ts` guards it."
- Add a section `## Accepted behavior` before `## Tests`: "Two quick guest messages may get two
  replies (accepted, no change, issue #44). Runs are serialized per conversation (concurrency 1),
  and each run's `load` reads the thread including the previous reply, so the second reply is
  coherent. The `newer_message` check at the start still merges messages that were waiting in the
  queue: a run whose message is no longer the newest skips."

### Step 5: docs/conditional-docs.md

- After line 60 (last `guest-conversation-agent-rls.md` condition) add
  `    - When relying on the conversation UNIQUE (one per guest per unit)`.
- After line 92 (last `guest-messages.md` condition) add
  `   - When changing`/chats/[conversationId]` (read-only history of a deleted unit) or the Realtime reload`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --write supabase/app_docs apps/web/app_docs apps/guest-communication-agent/app_docs docs/conditional-docs.md specs/patch/patch-adw-d0c8f3fa-complete-step-9-docs.md` then `yarn prettier --check .`
- `yarn knip`
- `grep -n "per guest per property\|(guest_id, property_id)" supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/login.md || true` - must print nothing.
- `grep -rn "$(printf '\342\200\224')" docs supabase/app_docs supabase/migrations supabase/tests apps/web/src apps/web/app_docs apps/guest-communication-agent/app_docs specs/issue-44-* specs/patch/patch-adw-d0c8f3fa-* || true` - must print nothing (no em-dashes).

## Patch Scope

**Lines of code to change:** about 70 lines of Markdown across 5 files, no code
**Risk level:** low
**Testing required:** formatting and dead-code checks plus the wording and em-dash greps; no code
or schema changes, so no typecheck, unit or pgTAP rerun is needed
