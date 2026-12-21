# Patch: document the two-pane guest chats inbox (spec step 13)

## Metadata

adw_id: `d30df457`
review_change_request: `Issue #1: Spec step 13 (Documentation) is not in the diff. Four existing docs (host-inbox.md, guest-messages.md, login.md, ui-shell.md) and docs/conditional-docs.md contradict the code; the new feature doc apps/web/app_docs/guest-chats-inbox.md and its index entry are missing. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-253-adw-d30df457-sdlc_planner-guest-chats-two-pane-inbox.md`
**Issue:** `git diff origin/develop --stat -- docs apps/web/app_docs` is empty. The docs still describe
the `<tenant name> (host)` label and the deleted `loadConversationHostName`, the thread and the
message actions under `src/app/stay/[unitId]/`, the removed `history` stay view, `/chats` as a list
of links and `/chats/[conversationId]` as a deleted-unit-only history. The feature doc and its index
entry do not exist.
**Solution:** Docs-only change, no code. Fix each stale passage so it matches the code on this
branch, create `apps/web/app_docs/guest-chats-inbox.md` and append its entry at the end of the
`## apps/web` section of `docs/conditional-docs.md` (same as the precedent, commit 43cf812, which
put the docs on the feature branch).

Facts from the code to use (check them while editing):

- `src/lib/chat-thread.ts` `senderLabel`: `You`, `Assistant`, `Host` for a host message (no tenant
  name).
- `src/lib/stay-view.ts` `stayChatView`: `own`, `none`, `start` (no `thread` or `history`).
  `CHAT_OFF_TEXT` is shown under a read-only thread on `/chats/<id>`.
- `src/app/stay/[unitId]/actions.ts` `startChat`: on success `redirect(chatPath(id))`, which is
  `/chats/<conversationId>`; a 42501 from `ensure_conversation` still redirects back to the stay page.
- `src/app/chats/actions.ts`: `sendMessage` and `markMessagesRead` (moved from the stay folder).
- `src/app/chats/[conversationId]/chat-thread.tsx` (moved), `chat-header.tsx`, `page.tsx`.
- `src/app/chats/page.tsx`: redirects to the newest conversation at every width; `?list=1`
  (`chatListPath` in `src/lib/routes.ts`, the phone back link) shows the list alone; empty state
  `CHATS_EMPTY_TEXT` "No conversations yet".
- `src/app/chats/chats-layout.tsx`: two panes (list 320px from `sm`, full width on a phone), height
  `calc(100dvh - 2 * var(--space-3) - var(--space-6) - 1px - 2 * var(--space-5))` tied to the one-row
  top bar in `layout.tsx`. `chat-list.tsx` uses Radix `ScrollArea` and `Avatar`.
- `src/app/chats/load-chats.ts` + `src/lib/guest-chats.ts`: one query `GUEST_CHAT_SELECT`
  (conversations with the last `message` embedded, ordered and limited through `referencedTable`),
  read under RLS with the user's session; unit names from `get_public_unit` per distinct unit;
  `DELETED_UNIT_TEXT` "Unit no longer listed"; `previewText`, `avatarLetter`, `listDate`, `chatRows`.
- The `conversation_host_name` RPC and its pgTAP tests stay in the database, unused by web.

## Files to Modify

- `apps/web/app_docs/host-inbox.md`
- `apps/web/app_docs/guest-messages.md`
- `apps/web/app_docs/login.md`
- `apps/web/app_docs/ui-shell.md`
- `docs/conditional-docs.md`
- `apps/web/app_docs/guest-chats-inbox.md` (new)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: host-inbox.md

- `## Guest label` (about lines 112-118): `senderLabel` returns `You`, `Assistant`, `Host` for a host
  message, with no tenant name. The thread is `src/app/chats/[conversationId]/chat-thread.tsx`
  (`data-role`, host styled differently). Drop the `loadConversationHostName` bullet; add that the
  `conversation_host_name` RPC stays in the database but the web app no longer calls it. Keep the
  Realtime bullet.
- Manual check step (about line 148): the answer is labelled "Host", not "<tenant name> (host)".

### Step 2: guest-messages.md

- Line 31: `sendMessage` lives in `apps/web/src/app/chats/actions.ts`.
- Line 37: the thread is `apps/web/src/app/chats/[conversationId]/chat-thread.tsx`.
- Lines 50-55: replace the stay-page `history`/`thread` bullet. The stay page only shows "Chat with
  us" (`stayChatView` `own`/`none`/`start`); `startChat` sends the guest to `/chats/<id>`.
- Lines 56-60+: `/chats/[conversationId]` is the thread page for every conversation (send box when
  chat is available, read-only with `CHAT_OFF_TEXT` when chat is off or the unit was deleted); keep
  the `isUuid` 404, login redirect, guest-profile/`guest_id` 404 and `failOnDbError` facts; drop the
  redirect to `/stay/<unitId>`. Link `guest-chats-inbox.md`.
- Line 82: `markMessagesRead` in `src/app/chats/actions.ts`. Line 117: `src/app/chats/actions.unit.test.ts`.
- Fix any other `src/app/stay/[unitId]/chat-thread.tsx` or `history` mention in the file
  (`grep -n "stay/\[unitId\]\|history" apps/web/app_docs/guest-messages.md`).

### Step 3: login.md and ui-shell.md

- `login.md` line 36-39 (`/chats`): the guest inbox, two panes; redirects to the newest
  conversation, `?list=1` shows the list alone, "No conversations yet" when empty, deleted unit shows
  "Unit no longer listed"; see `guest-chats-inbox.md`.
- `login.md` lines 160-164: `stayChatView` picks `own`, `none` or `start`; `startChat` redirects to
  `/chats/<conversationId>` on success and back to the stay page on any 42501 (keep the issue #24
  sentence).
- `ui-shell.md` line 84: the thread is `src/app/chats/[conversationId]/chat-thread.tsx` (bubble
  styles unchanged). Add a bullet: `/chats` uses the two-pane `ChatsLayout`
  (`src/app/chats/chats-layout.tsx`, height constant tied to the one-row top bar), the list in a
  Radix `ScrollArea` with an `Avatar` letter per row (`chat-list.tsx`), and `chat-header.tsx` with
  the phone back link to `/chats?list=1`.

### Step 4: create guest-chats-inbox.md

- Sections: Overview (issue #253); Routes (`/chats` redirect at every width and why: no server-side
  viewport; `?list=1`; `/chats/<id>`; empty state); Last message (the one embedded query, ordered and
  limited through `referencedTable`, read under RLS with the user's session so a guest only sees
  their own conversations and messages; unit names via `get_public_unit`); Layout (the height
  constant and that it must change if the top bar stops being one row; list 320px from `sm`);
  Phone (one pane at a time, back arrow to `/chats?list=1`); Host label ("Host",
  `conversation_host_name` unused by web); Stay page ("Chat with us" -> `startChat` ->
  `/chats/<id>`); Files; Tests (`guest-chats.unit.test.ts`, `routes.unit.test.ts`,
  `stay-view.unit.test.ts`, `chat-thread.unit.test.ts`, `chats/page.unit.test.ts`,
  `chats/[conversationId]/page.unit.test.ts`, `chats/actions.unit.test.ts`,
  `stay/[unitId]/actions.unit.test.ts`, `stay/[unitId]/page.unit.test.ts`,
  `guest-messages.integration.test.ts` embedded query, `login.integration.test.ts`).
- Plain hyphens or "to"; never an em-dash.

### Step 5: docs/conditional-docs.md

- `guest-messages.md` entry (lines 148-151): `/stay/[unitId]` -> `/chats/[conversationId]` for the
  message box; replace the `history` view condition and the "read-only history of a deleted unit"
  wording with: "When changing `/chats/[conversationId]` (the thread page, read-only when chat is off
  or the unit was deleted) or the Realtime reload".
- Append at the end of the `## apps/web` section (just before `## apps/guest-communication-agent`):
  ```
  - `apps/web/app_docs/guest-chats-inbox.md`
    - Conditions:
      - When changing `/chats`, `/chats/[conversationId]`, the conversation list, its previews or the two-pane layout
      - When changing where `startChat` sends the guest or the stay page's "Chat with us" button
      - When changing how a host message is labelled for the guest
  ```

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn check:em-dash`
- `yarn prettier --check .` (on failure `yarn prettier --write .` then re-check)
- `git diff origin/develop --stat -- docs apps/web/app_docs` lists the six files.
- `grep -n "loadConversationHostName\|(host)\|stay/\[unitId\]/chat-thread\|stay/\[unitId\]/actions.ts" apps/web/app_docs/*.md` returns nothing (other than historical issue notes that name a past path explicitly as old).
- `yarn turbo run typecheck --filter=./apps/web` (regression only; no code change expected).

## Patch Scope

**Lines of code to change:** about 40 lines edited in existing docs, about 90 lines new doc, 6 lines index
**Risk level:** low
**Testing required:** em-dash and prettier checks; docs only, no runtime change
