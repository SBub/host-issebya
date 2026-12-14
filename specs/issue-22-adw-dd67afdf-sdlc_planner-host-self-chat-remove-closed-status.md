# Bug: Hosts can chat on their own units; the `closed` conversation status strands guests

## Metadata

issue_number: `22`
adw_id: `dd67afdf`
issue_json: `{"number":22,"title":"Hosts cannot chat on their own units; remove the closed conversation status"}`

## Bug Description

Two defects found while testing M0.3b (#19) by hand.

1. **A host can chat as a guest on their own tenant's unit.** A logged-in owner or staff member who
   opens `/stay/<unitId>` for a unit of their own tenant sees "Chat with us". Clicking it calls
   `ensure_guest` and `ensure_conversation`, which create a `guest` row and a `conversation` whose
   `tenant_id` is the host's own tenant (seen locally: `host@test.local` has a conversation on the
   demo tenant's unit). Test chats mix into real guest data and, from M2, into billing. Expected:
   the database refuses (both `ensure_conversation` and a direct insert into `conversation`), and
   the page shows "This is your property" with no chat UI. A host still chats normally on other
   tenants' units.
2. **A `closed` conversation can never be posted into again.** There is one thread per guest per
   property, kept forever. `closed` adds reopen logic (`private.reopen_closed_conversation`, the
   reopen branch in `ensure_conversation`) and a bug: `/stay/<unitId>` renders an existing thread
   without calling `ensure_conversation`, so a closed thread is never reopened, and the guest
   message insert policy refuses every new guest message (`status <> 'closed'`). Expected: the
   status set is `open`, `waiting_for_host`, `human`; `closed` is refused by the CHECK and no
   reopen code exists.

## Problem Statement

- `public.ensure_conversation` and the `conversation_insert_guest` policy never compare the
  caller's memberships with the unit's tenant, so a member can open a guest conversation with
  their own tenant. `/stay/[unitId]/page.tsx` never checks membership either.
- `conversation.status` allows `closed`; the guest message insert policy blocks closed threads,
  and the only path back to `open` (`ensure_conversation`) is not on the page's read path.

## Solution Statement

One new migration (never edit an applied one) that:

- migrates `closed` rows to `open`, then replaces the status CHECK with
  `('open', 'waiting_for_host', 'human')`;
- recreates `message_insert_guest` without the `status <> 'closed'` condition, every other
  condition kept verbatim;
- replaces `ensure_conversation` (same signature, still security invoker): no reopen branch, and a
  new refusal (42501, `a host cannot chat on their own property`) when the unit's tenant is in
  `private.member_tenant_ids()`; then drops `private.reopen_closed_conversation(uuid)`;
- recreates `conversation_insert_guest` with the extra condition
  `tenant_id not in (select private.member_tenant_ids())`.

In `apps/web`: a loader `isOwnUnit` (RLS-only read of `property_unit`, which members can select
and guests cannot) and a pure view chooser `stayChatView`; `/stay/<unitId>` shows "This is your
property" for members and no chat UI; `startChat` redirects back on the new refusal. pgTAP tests,
an integration test and a unit test cover every rule; docs updated.

## Steps to Reproduce

1. `yarn supabase start && yarn supabase db reset` (local only).
2. Member chat: as owner A in pgTAP (or `host@test.local` in the browser), `select
public.ensure_guest(null); select public.ensure_conversation('<own unit with chat>');` returns a
   conversation row with the host's own `tenant_id` (expected: 42501). The page
   `/stay/5eed0000-0000-4000-8000-000000000021` logged in as `host@test.local` shows "Chat with us".
3. Closed thread: as the superuser `update public.conversation set status = 'closed' where id = ...`
   succeeds (expected: 23514 CHECK violation); the guest's message insert into that conversation
   then fails with 42501, and reloading `/stay/<unitId>` shows the thread without reopening it.

## Root Cause Analysis

- `ensure_conversation` (`supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql:147-197`)
  checks login, guest row, unit existence and chat availability, but not membership. The guest
  insert policy (same file, lines 112-121) checks the guest id, `status = 'open'` and chat
  availability, but not membership. A host's login can have a guest row (one login, two
  profiles), so both pass.
- `/stay/[unitId]/page.tsx` decides only on `chat_available` and an existing conversation.
- `closed` exists in the CHECK (`20261210205600_guest_conversation_schema.sql:67-68`). The guest
  message insert policy (`20261213154207_close_guest_side_holes.sql:115-126`) refuses closed
  threads, and the reopen (`20261214081135_host_profiles_chat_opt_in.sql:128-142, 187-193`) runs
  only inside `ensure_conversation`, which the page does not call when a thread already exists.
  The status itself is the wrong model (host-side "done" and blocking are future, separate
  features), so the fix removes it instead of patching the read path.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `apps/web/AGENTS.md` - conventions (anon key only, writes via server actions, no
  tenant filters where RLS decides, `isUuid` on route ids, integration tests local only).
- `docs/conditional-docs.md` - index; the `supabase/app_docs/guest-conversation-agent-rls.md`
  condition "When changing the reply trigger or reopening a conversation" must be reworded.
- `docs/design/multi-tenant.md` - D2 `conversation` row (status list) and section 9 "Hosts and
  guests" (rule 1).
- `supabase/app_docs/guest-conversation-agent-rls.md` - documents the status values, the guest
  message policy, the reopen function and the tests; must be updated.
- `supabase/app_docs/tenant-core-schema.md` - pgTAP helpers and isolation test conventions (read).
- `apps/web/app_docs/login.md` - documents `ensure_conversation` reopen behaviour and the stay page;
  must be updated.
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - original status CHECK
  (inline, so its name is `conversation_status_check`).
- `supabase/migrations/20261210140108_tenant_core_rls.sql` - `private.member_tenant_ids()`
  (security definer, executable by `authenticated`).
- `supabase/migrations/20261213154207_close_guest_side_holes.sql` - current `message_insert_guest`
  (lines 115-126) to recreate without the status condition.
- `supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql` - current
  `conversation_insert_guest`, `private.reopen_closed_conversation`, `ensure_conversation`.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants()` (owner A `...a1`, staff A
  `...a2`, owner B `...b1`, units A `...0002-...0a`, B `...0002-...0b`), `tests.authenticate_as`.
- `supabase/tests/ensure_conversation.test.sql` - has the reopen tests (lines 129-143) to replace.
- `supabase/tests/conversation.test.sql` - uses `status = 'closed'` in four update assertions
  (lines 96, 117, 129) to change.
- `supabase/tests/message.test.sql` - "closed conversation takes no more guest messages"
  (lines 363-374) to replace.
- `supabase/tests/chat_availability.test.sql` - model for a direct-insert refusal test.
- `apps/web/src/app/stay/[unitId]/page.tsx` - the page to change.
- `apps/web/src/app/stay/[unitId]/actions.ts` - `startChat`, must handle the new refusal.
- `apps/web/src/lib/profiles.ts` - RLS data loaders shared by pages and integration tests; gets
  `isOwnUnit`.
- `apps/web/tests/integration/login.integration.test.ts`, `demo-seed.ts`, `local-supabase.ts` -
  integration test and demo seed ids (`host@test.local` owns `chatUnitId`).

### New Files

- `supabase/migrations/<timestamp>_hosts_no_self_chat_drop_closed_status.sql` - created with
  `yarn supabase migration new hosts_no_self_chat_drop_closed_status`.
- `supabase/tests/own_unit_chat.test.sql` - pgTAP: members refused on their own unit, allowed on
  another tenant's unit.
- `apps/web/src/lib/stay-view.ts` - pure `stayChatView` and the `OWN_PROPERTY_TEXT` constant.
- `apps/web/src/lib/stay-view.unit.test.ts` - unit test of `stayChatView`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration

- `yarn supabase migration new hosts_no_self_chat_drop_closed_status`. Header comment naming issue
  #22, `docs/design/multi-tenant.md` D2 and section 9 "Hosts and guests", and the two decisions.
- Status:
  ```sql
  update public.conversation set status = 'open' where status = 'closed';
  alter table public.conversation drop constraint conversation_status_check;
  alter table public.conversation add constraint conversation_status_check
    check (status in ('open', 'waiting_for_host', 'human'));
  ```
  (Confirm the existing name with `select conname from pg_constraint where conrelid =
'public.conversation'::regclass and contype = 'c'` on the local DB before writing it.)
- Guest message insert: `drop policy message_insert_guest on public.message;` then recreate it
  exactly as in `20261213154207_close_guest_side_holes.sql:115-126` but with the subquery
  `select tenant_id, id from public.conversation where guest_id in (select private.current_guest_ids())`
  (no status condition).
- `create or replace function public.ensure_conversation(property_unit_id uuid)`: same signature,
  return type, `security invoker`, `set search_path = ''` and the same checks in the same order
  (login 42501, guest row P0002, unit found P0002), then the new check, then chat availability:
  ```sql
  if v_tenant in (select private.member_tenant_ids()) then
    raise exception 'a host cannot chat on their own property' using errcode = '42501';
  end if;
  ```
  Keep the insert `on conflict (guest_id, property_id) do nothing` and the final select; remove
  the `if v_row.status = 'closed'` branch. Re-issue `revoke all ... from public, anon` and
  `grant execute ... to authenticated`. The membership check goes after the guest row check so
  the existing "logged-in user without a guest row" test (staff A) still gets P0002.
- `drop function private.reopen_closed_conversation(uuid);` (after the new `ensure_conversation`).
- `drop policy conversation_insert_guest on public.conversation;` and recreate it with every
  existing condition plus `and tenant_id not in (select private.member_tenant_ids())`.
- No em-dashes. Never edit an applied migration.

### 2. pgTAP: own unit refusals (new file `supabase/tests/own_unit_chat.test.sql`)

- `begin; select plan(n); select tests.seed_two_tenants();` Make chat available on unit A and
  unit B (`plan = 'pro'` on both tenants, `chat_enabled = true` on both units) so only membership
  decides.
- Owner A (`...a1`): `select public.ensure_guest(null);` then `throws_ok` on
  `ensure_conversation('<unit A>')` with `'42501', 'a host cannot chat on their own property'`;
  `throws_ok` a direct `insert into public.conversation (tenant_id, guest_id, property_id,
property_unit_id)` for tenant A, unit A with their own guest id: `'42501'`.
- Staff A (`...a2`): same two refusals.
- Owner A on unit B: `lives_ok`/`isnt` on `ensure_conversation('<unit B>')`, returned `tenant_id`
  is tenant B. Same for staff A on unit B through a direct insert or `ensure_conversation`.
- After clearing auth: `is` count of conversations on tenant A for owner A's and staff A's guest
  rows is 0.

### 3. pgTAP: replace the `closed` tests

- `ensure_conversation.test.sql`: update the header comment; replace the "A closed conversation
  reopens" block (lines 129-143) with: `throws_ok` on
  `update public.conversation set status = 'closed' where id = ...` as superuser with `'23514'`
  ("closed is refused by the CHECK"); keep the guest message `lives_ok` into the conversation and
  the `human` and `waiting_for_host` cases; add `hasnt_function('private',
'reopen_closed_conversation', array['uuid'], ...)`. Fix `plan(n)`.
- `message.test.sql`: replace lines 363-374 with `throws_ok` on setting `closed` (23514), and a
  `lives_ok` that guest X posts into a `human` (or `waiting_for_host`) conversation, proving the
  policy no longer depends on the status. Fix `plan(n)`.
- `conversation.test.sql`: change the four `set status = 'closed'` updates (lines 96, 117, 129)
  to a valid status (`'human'`/`'waiting_for_host'`) so they still test the "affects no row"
  rules; add one superuser `throws_ok` that `closed` is refused with 23514. Fix `plan(n)`.
- Check `chat_availability.test.sql` still passes unchanged (its direct-insert cases use the
  stranger, not a member).

### 4. Web: loader and view chooser

- `apps/web/src/lib/profiles.ts`: add
  `isOwnUnit(supabase: SupabaseClient, unitId: string): Promise<boolean>` that runs
  `supabase.from("property_unit").select("id").eq("id", unitId).maybeSingle()` and returns
  `data !== null` (throw on error, as the other loaders do). Comment: members can select their
  tenant's units, guests and other hosts cannot, so RLS alone decides; no tenant filter.
- New `apps/web/src/lib/stay-view.ts`:
  - `export const OWN_PROPERTY_TEXT = "This is your property";`
  - `export type StayChatView = "own" | "none" | "thread" | "start";`
  - `export function stayChatView(input: { isOwnUnit: boolean; chatAvailable: boolean;
hasConversation: boolean }): StayChatView` returning `"own"` first when `isOwnUnit`, then
    `"none"` when chat is not available, `"thread"` when a conversation exists, else `"start"`.

### 5. Web: page and action

- `apps/web/src/app/stay/[unitId]/page.tsx`: after `getUser()`, when `user` is set call
  `isOwnUnit(supabase, unit.id)`. Skip the guest/conversation/message reads when it is true. Pick
  the branch with `stayChatView`; `"own"` renders `<p>{OWN_PROPERTY_TEXT}</p>` and no form, no
  thread. Use `loadGuestProfile` from `profiles.ts` instead of the inline guest query if it
  simplifies; keep the `guest_id` filter on the conversation read.
- `apps/web/src/app/stay/[unitId]/actions.ts`: treat
  `error.code === "42501" && error.message === "a host cannot chat on their own property"` like
  the chat-not-available case: `redirect(stayPath)` (the page then shows "This is your property").

### 6. Web tests

- `apps/web/src/lib/stay-view.unit.test.ts`: each branch of `stayChatView`, including `"own"`
  winning over an available chat and an existing conversation.
- `apps/web/tests/integration/login.integration.test.ts`: new `it("shows This is your property to
the host on their own unit", ...)` after `requireDemoSeed`: log in as `DEMO_SEED.hostEmail`;
  `isOwnUnit(host, DEMO_SEED.chatUnitId)` is true and `stayChatView({ isOwnUnit: true,
chatAvailable: true, hasConversation: false })` is `"own"` with `OWN_PROPERTY_TEXT` equal to
  "This is your property"; `ensure_guest` succeeds, then `ensure_conversation` on
  `chatUnitId` returns `error.code === "42501"`; a fresh guest login gets `isOwnUnit` false on the
  same unit and `ensure_conversation` succeeds. Also, in the first test, after host B exists, host
  B (`ensure_guest`) opens a conversation on `DEMO_SEED.chatUnitId` without error (a host still
  chats on other tenants' units).

### 7. Docs

- `docs/design/multi-tenant.md`: D2 `conversation` row status becomes `(open, waiting_for_host,
human)` and the row gains "No closed status: one thread per guest per property, kept forever.
  Host-side archiving and blocking a guest are separate, later features." (keep the markdown table
  valid; run prettier). Section 9 "Hosts and guests": add rule 1, "A member (owner or staff) of a
  tenant cannot open a guest conversation on that tenant's units; `ensure_conversation` and the
  guest insert policy refuse it and the unit page shows "This is your property". Testing one's own
  agent is a later host-side preview." Do not touch line 583 (`provider_health` `closed`, unrelated).
- `supabase/app_docs/guest-conversation-agent-rls.md`: status values without `closed`; message
  table row and rules without "not `closed`"; replace the reopen section with the member refusal
  in `ensure_conversation` and `conversation_insert_guest`; list the new migration and
  `own_unit_chat.test.sql`; update the test list.
- `apps/web/app_docs/login.md`: `ensure_conversation` no longer reopens; it refuses a member of
  the unit's tenant (42501); `/stay/<unitId>` shows "This is your property" to members; mention
  `isOwnUnit` and `stayChatView`.
- `docs/conditional-docs.md`: reword the guest-conversation condition "When changing the reply
  trigger or reopening a conversation" to "When changing the reply trigger, the conversation
  status set or who may open a conversation (members refused on their own units)", and add the new
  migration to the `apps/web/app_docs/login.md` line under `supabase`.

### 8. Browser evidence (review phase)

- E2E is `none` in the profile and `web` may not be started by ADW, so there is no spec and no
  screenshot task; the review is from the diff and test output. The integration test of task 6
  covers the page decision. A human may check `/stay/5eed0000-0000-4000-8000-000000000021` as
  `host@test.local` (shows "This is your property", no button) and as another login (shows "Chat
  with us"), at any viewport.

### 9. Run the Validation Commands

## Test Coverage

- pgTAP `supabase/tests/own_unit_chat.test.sql`: owner and staff of tenant A are refused on A's
  unit through `ensure_conversation` and a direct insert, and succeed on B's unit; fails today
  because both calls succeed.
- pgTAP updates in `ensure_conversation.test.sql`, `message.test.sql`, `conversation.test.sql`:
  `closed` is refused by the CHECK (23514), the reopen function is gone, and a guest posts into a
  non-`open` thread; fail today because `closed` is accepted and the function exists.
- Vitest integration (`login.integration.test.ts`): the demo host gets the "own" view ("This is
  your property") and a 42501 from `ensure_conversation` on their own unit; another login does
  not; fails today because `isOwnUnit`/`stayChatView` do not exist and the RPC succeeds.
- Vitest unit (`stay-view.unit.test.ts`): the view precedence, "own" first.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local database (idempotent).
- Before the fix (reproduce): `yarn supabase db reset && yarn supabase test db` with only the new
  test files added fails on `own_unit_chat.test.sql` and the `closed` CHECK assertions.
- `yarn supabase db reset` - applies every migration, including the new one, plus the seed.
- `yarn supabase test db` - every pgTAP file passes.
- `yarn turbo run typecheck --filter=./apps/web` - types.
- `yarn turbo run lint --filter=./apps/web` - lint.
- `yarn prettier --check .` - format (docs tables and SQL-adjacent markdown included).
- `yarn knip` - new exports are all used.
- `yarn turbo run test --filter=./apps/web` - unit and integration tests (integration runs since
  local Supabase is up).
- `yarn turbo run build --filter=./apps/web` - web build.
- `yarn turbo run build` - unfiltered, since `supabase/` changed too.

## Notes

- No new dependency.
- Existing member conversations on a host's own tenant (local data only) are not deleted by the
  migration; the issue does not ask for it and `db reset` removes them locally. Mention this in the
  PR.
- `private.member_tenant_ids()` is security definer and already granted to `authenticated`, so the
  policy and the function can use it without recursion.
- Commits: `fix(db): ...` for the migration and tests, `fix(web): ...` for the app, `docs: ...`
  for docs (scopes per the profile). No em-dashes anywhere.
