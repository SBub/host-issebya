# Bug: One conversation per unit, Realtime reload, deleted-unit history

## Metadata

issue_number: `44`
adw_id: `d0c8f3fa`
issue_json: `{"number":44,"title":"One conversation per unit, Realtime reload, deleted-unit history"}` (full body in the GitHub issue #44)

## Bug Description

A conversation is unique per guest per **property** (`conversation_guest_id_property_id_key UNIQUE (guest_id, property_id)`, `supabase/migrations/20261210205600_guest_conversation_schema.sql:77`), but every other part of the chat is per **unit**: the chat switch (`property_unit.chat_enabled`), `unit_chat_available`, the guest insert policies and the agent's facts all read the conversation's `property_unit_id`, and the page lives at `/stay/[unitId]`.

Actual behavior with the demo seed (property "5eed...011" has "Sea View Apartment" with chat on and "Garden Apartment" with chat off):

- A guest who chatted on Sea View and then opens Garden's page sees the Sea View thread, because `apps/web/src/app/stay/[unitId]/page.tsx:58-63` looks the conversation up by `property_id`.
- If Garden's chat is on, `ensure_conversation(garden)` returns the existing Sea View row (`on conflict (guest_id, property_id) do nothing`, then select by property), so the guest's Garden questions land in the Sea View thread and the agent answers with Sea View's facts (`agent-db.ts` `load()` reads the unit from `conversation.property_unit_id`).
- If only Garden has chat on, sends on Garden's page are refused, because the thread's unit (Sea View) has chat off.

Expected: one conversation per guest per unit; Garden and Sea View pages each show their own thread; the agent replies with the facts of the unit the guest is looking at.

Three smaller defects from the same reviews:

1. Realtime gap: `chat-thread.tsx:57-72` subscribes but never reloads when the channel becomes `SUBSCRIBED` (first join or a rejoin after a reconnect). A message inserted between the server render and the join, or during a disconnect, is never shown until a full reload, and "Typing..." can stay on screen because `replyIndicator` never sees the assistant reply.
2. Deleted unit: `page.tsx:40-43` calls `notFound()` when `get_public_unit` returns no row, so a guest whose unit was deleted (conversation kept with `property_unit_id` null by `on delete set null`) has no way to read their history. `/chats` shows "Unit no longer listed" with no link.
3. Ignored query errors: the conversation and message queries on the stay page (`page.tsx:58` and `:70`) and the `get_public_unit` call on `/chats` (`chats/page.tsx:51`) ignore `error`, so an expired session renders an empty thread instead of the #21 session-expired logout.

## Problem Statement

Make the conversation unit-scoped end to end (database UNIQUE, `ensure_conversation`, the stay page lookup), reload the thread whenever Realtime (re)subscribes, give guests a read-only history view for conversations whose unit was deleted, and route every ignored Supabase error on the stay and chats pages through `failOnDbError`.

## Solution Statement

- Database (new migration, never edit an applied one): a guard that raises a clear error if any `(guest_id, property_unit_id)` pair has more than one conversation; drop `conversation_guest_id_property_id_key`; add `conversation_guest_id_property_unit_id_key UNIQUE (guest_id, property_unit_id)`; `create or replace` `public.ensure_conversation(property_unit_id)` with the same signature, security and checks, but `on conflict (guest_id, property_unit_id) do nothing` and the final select by `guest_id` and `property_unit_id`. `conversation.property_id` stays. Nulls never collide, which is fine: a thread without a unit accepts no new messages (`message_insert_guest` requires `unit_chat_available`).
- The guard lives in `private.assert_unique_unit_conversations()` (called by the migration, revoked from `public`, `anon`, `authenticated`) so pgTAP can prove it fires.
- Web `/stay/[unitId]`: find the conversation by `.eq("property_unit_id", unit.id)`; check `error` of both the conversation and message queries through `failOnDbError`.
- Web `/chats`: check the `get_public_unit` error through `failOnDbError`; a row whose unit is gone links to a new `/chats/[conversationId]` page.
- Web `/chats/[conversationId]` (new, protected by the existing `/chats` prefix in `src/lib/routes.ts`): `isUuid` check, load the caller's guest row, select the conversation by `id` and `guest_id` (RLS decides visibility, the `guest_id` filter keeps a host's tenant threads out); not found is a 404; a conversation that still has a unit redirects to `/stay/<unitId>`; otherwise load the messages and render `ChatThread` with `canSend={false}` and `CHAT_OFF_TEXT` ("Chat is not available for this unit right now."). `/stay/[unitId]` for an unknown unit stays a 404.
- Realtime: move the subscribe logic out of the component into a small, testable `src/lib/thread-subscription.ts` that subscribes to inserts and, on every `SUBSCRIBED` status (first join and each rejoin), loads the conversation's messages with the browser client and hands each row to the reducer's existing `received` action, which already merges by message id and matches pending sends by `client_message_id`. A load error is ignored on the client (the next SUBSCRIBED or a page reload retries; the server pages already route auth errors).
- Docs: D2 and D3 in `docs/design/multi-tenant.md`, the supabase, web and agent app docs; document the accepted "two quick guest messages may get two replies" behavior in the agent app doc.

## Steps to Reproduce

1. `yarn supabase start && yarn supabase db reset` (demo seed).
2. As the host (`host@test.local`), turn chat on for "Garden Apartment" (both units now have chat on).
3. As a guest, open `/stay/5eed0000-0000-4000-8000-000000000021` (Sea View), click "Chat with us", send "hello".
4. Open `/stay/5eed0000-0000-4000-8000-000000000022` (Garden): the Sea View thread is shown, no "Chat with us" form.
5. In SQL: `select public.ensure_conversation('<garden>')` as that guest returns the Sea View conversation (`property_unit_id` = Sea View). The current pgTAP test `ensure_conversation.test.sql` even asserts "another unit of the same property returns the same conversation".
6. Delete the unit as the host, then open `/stay/<deleted unit id>`: 404; `/chats` shows "Unit no longer listed" with no way to the history.

## Root Cause Analysis

The data model's identity for a thread (D2/D3: "one thread per guest per property") was chosen before units became the unit of chat availability (issue #19), of the insert policy (#24) and of the agent's facts (#32). Those later changes all key off `conversation.property_unit_id`, which only records the _first_ unit asked about. The UNIQUE, `ensure_conversation`'s `on conflict` target and the page lookup were never moved to the unit, so any second unit of a property reuses the first unit's thread. The agent itself is correct: it reads whatever unit the conversation points at; the conversation simply points at the wrong unit.

The Realtime gap is a classic subscribe race: the server-rendered `initialMessages` snapshot and the moment the channel joins are not the same instant, and `.subscribe()` is called without a status callback, so nothing refetches on join or rejoin.

The deleted-unit 404 exists because the only history entry point is keyed by a unit id that no longer exists. The ignored errors are destructuring `{ data }` only.

## Relevant Files

Use these files to fix the bug:

- `docs/design/multi-tenant.md` - D2 table row for `conversation` (line ~258), the UNIQUE table (line ~274), D3 first-message paragraph (line ~386): change "per property" to "per unit".
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - defines `conversation_guest_id_property_id_key`; read only, never edit.
- `supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql` - the current `ensure_conversation` body to copy into the new migration; read only.
- `supabase/migrations/20261213154207_close_guest_side_holes.sql` - `on delete set null (property_unit_id)`: why a deleted unit leaves a null unit; read only.
- `supabase/tests/ensure_conversation.test.sql` - asserts per-property behavior and `col_is_unique(guest_id, property_id)`; must flip.
- `supabase/tests/conversation.test.sql` - the 23505 "one conversation per guest per property" case and the `col_is_unique` assertion; must flip.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `tests.authenticate_as`.
- `supabase/app_docs/guest-conversation-agent-rls.md` - tables, idempotency UNIQUEs, tests list; add a section for this migration.
- `apps/web/src/app/stay/[unitId]/page.tsx` - lookup by property, ignored errors, `notFound()` for a missing unit.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts` - chainable query mock; extend to record `eq` filters and return errors.
- `apps/web/src/app/stay/[unitId]/chat-thread.tsx` - the Realtime effect to replace.
- `apps/web/src/app/chats/page.tsx` - ignored `get_public_unit` error; deleted-unit row without a link.
- `apps/web/src/lib/chat-thread.ts` - `MessageRow`, `threadReducer` `received` (merge by id), `replyIndicator`.
- `apps/web/src/lib/stay-view.ts` - `CHAT_OFF_TEXT`.
- `apps/web/src/lib/supabase/db-failure.ts` - `failOnDbError`.
- `apps/web/src/lib/supabase/client.ts` - browser client used for the reload.
- `apps/web/src/lib/profiles.ts` - `loadGuestProfile`.
- `apps/web/src/lib/uuid.ts` - `isUuid`.
- `apps/web/src/lib/routes.ts` - `/chats` is already a protected prefix, so `/chats/[conversationId]` needs no change.
- `apps/web/src/app/stay/[unitId]/actions.unit.test.ts` - pattern for mocking `next/navigation` `redirect`.
- `apps/web/app_docs/login.md` - describes `ensure_conversation` as idempotent on `(guest_id, property_id)`.
- `apps/web/app_docs/guest-messages.md` - Realtime subscription and the `history` view.
- `apps/web/AGENTS.md` - `failOnDbError`, `isUuid`, `@/` imports (also in `vi.mock`), no writes from client components.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `load()` reads facts from `conversation.property_unit_id`; no code change expected.
- `apps/guest-communication-agent/tests/tenant-agent/agent-db.unit.test.ts` and `fake-agent-db.ts` - add the per-unit facts test.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - document the accepted double-reply behavior.
- `apps/guest-communication-agent/AGENTS.md` - workspace rules.
- `docs/conditional-docs.md` - index; update the `guest-messages.md` conditions if the new route is added there.

### New Files

- `supabase/migrations/<timestamp>_conversation_per_unit.sql` - created with `yarn supabase migration new conversation_per_unit`.
- `supabase/tests/conversation_per_unit.test.sql` - pgTAP for the new UNIQUE, `ensure_conversation` per unit and the duplicate guard.
- `apps/web/src/lib/thread-subscription.ts` - subscribe plus reload on every SUBSCRIBED.
- `apps/web/src/lib/thread-subscription.unit.test.ts` - mocked channel test.
- `apps/web/src/app/chats/[conversationId]/page.tsx` - read-only history for a conversation whose unit was deleted.
- `apps/web/src/app/chats/[conversationId]/page.unit.test.ts`
- `apps/web/src/app/chats/page.unit.test.ts`

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read the conventions

- Read root `AGENTS.md`, `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`, `docs/design/multi-tenant.md` D2 and D3, `supabase/app_docs/guest-conversation-agent-rls.md`, `apps/web/app_docs/login.md`, `apps/web/app_docs/guest-messages.md`, `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`.

### 2. Write the failing pgTAP test first

- Create `supabase/tests/conversation_per_unit.test.sql` (`begin; select plan(n); select tests.seed_two_tenants(); ... select * from finish(); rollback;`), modelled on `ensure_conversation.test.sql`: add a second unit `Unit A2` on property A, a guest row for the stranger, tenant A on `pro` with chat on for both units.
- Cases:
  - same guest, same unit twice through `ensure_conversation` gives the same id;
  - same guest, two units of one property gives two different ids, each row's `property_unit_id` is the unit asked about and both share `property_id`;
  - count of the stranger's conversations on property A is 2;
  - another guest (guest X, `...d1`) calling `ensure_conversation` on Unit A2 gets their own new conversation, not the stranger's;
  - a direct insert of a second row with the same `(guest_id, property_unit_id)` throws `23505`;
  - two rows with the same guest and a null `property_unit_id` on the same property are allowed (nulls never collide);
  - `col_is_unique('public','conversation', array['guest_id','property_unit_id'])` and `col_isnt_unique` (or `hasnt_index`/no constraint `conversation_guest_id_property_id_key` via `pg_constraint` count = 0) for the old pair;
  - duplicate guard: `private.assert_unique_unit_conversations()` lives when there are no duplicates; then, inside the test transaction, `alter table public.conversation drop constraint conversation_guest_id_property_unit_id_key`, insert a duplicate pair, and `throws_ok('select private.assert_unique_unit_conversations()', 'P0001', <the exact message>)` (the whole file is rolled back);
  - `authenticated` and `anon` have no execute privilege on `private.assert_unique_unit_conversations()`.
- Run `yarn supabase test db` and confirm it fails (the function and the UNIQUE do not exist yet; ensure_conversation returns the same id for two units).

### 3. Add the migration

- `yarn supabase migration new conversation_per_unit`.
- Header comment: issue #44, what changes and why (one thread per guest per unit; property_id stays for the composite FKs and the host inbox; nulls never collide and a unitless thread accepts no messages).
- `create function private.assert_unique_unit_conversations() returns void language plpgsql security invoker set search_path = ''`: if `exists (select 1 from public.conversation where property_unit_id is not null group by guest_id, property_unit_id having count(*) > 1)` then `raise exception 'conversation has duplicate (guest_id, property_unit_id) rows; merge them before applying this migration'` (errcode `P0001`, default). `revoke all ... from public, anon, authenticated`.
- `select private.assert_unique_unit_conversations();`
- `alter table public.conversation drop constraint conversation_guest_id_property_id_key;`
- `alter table public.conversation add constraint conversation_guest_id_property_unit_id_key unique (guest_id, property_unit_id);` with a comment line "One thread per guest per unit (D2, D3, issue #44)".
- `comment on table public.conversation is 'One chat thread between a guest and a host about one unit.';`
- `create or replace function public.ensure_conversation(property_unit_id uuid)`: copy the body from `20261214094327_hosts_no_self_chat_drop_closed_status.sql` unchanged except `on conflict (guest_id, property_unit_id) do nothing;` and the final `where c.guest_id = v_guest and c.property_unit_id = ensure_conversation.property_unit_id;`. Re-issue `revoke all ... from public, anon;` and `grant execute ... to authenticated;`.
- Do not touch any RLS policy.

### 4. Update the existing pgTAP tests to the new rule

- `supabase/tests/ensure_conversation.test.sql`: header comment to "per guest and unit"; the `other_unit` case now asserts `isnt(...)` ("another unit of the same property opens its own conversation"); the count for the stranger on property A becomes 2 (or count on unit A becomes 1); the "refused call added no conversation" count becomes 2; the final `col_is_unique` asserts `(guest_id, property_unit_id)`. Keep the plan count right.
- `supabase/tests/conversation.test.sql`: the 23505 case inserts a second row with the same guest and the same `property_unit_id` as an existing seeded conversation (give it a unit; check what `seed_two_tenants` sets for guest X's conversation and set the unit explicitly if it is null) and is renamed "one conversation per guest per unit"; the `col_is_unique` asserts `(guest_id, property_unit_id)`.
- Grep `supabase/tests/` for any other test that relies on one row per guest per property (for example a second `ensure_conversation` on another unit expecting the same id) and fix it.
- `yarn supabase db reset` then `yarn supabase test db`: everything passes.

### 5. Stay page: find by unit, route errors

- `apps/web/src/app/stay/[unitId]/page.tsx`: replace `.eq("property_id", unit.property_id)` with `.eq("property_unit_id", unit.id)`; take `{ data, error, status }` from the conversation query and the message query and `return failOnDbError({ status, error }, "Could not load the conversation" / "Could not load the messages")` when `error`. Update the comment above the lookup. `property_id` may stay in `PublicUnit` (it is returned by the RPC).
- Extend `page.unit.test.ts` (keep `@/` specifiers in `vi.mock`):
  - make the `query()` mock record `eq(column, value)` filters and allow a case to answer per filter, so the `conversation` table returns the Garden conversation only when `property_unit_id` is the Garden id and the Sea View conversation only for the Sea View id; render the page twice with the two unit ids (the `get_public_unit` mock returns the requested id and a different name) and assert each page shows only its own messages. This fails before the fix (the old code filters by `property_id`).
  - auth error: the conversation query, then (separately) the message query, answers `{ data: null, error: { code: "PGRST301", message: "JWT expired" }, status: 401 }`; mock `next/headers` (`headers()` returning a `Headers` with the current-path header from `@/lib/routes`) and `next/navigation` `redirect` to throw `REDIRECT:<path>`; assert the render rejects with the session-expired path from `sessionExpiredPath`. Check `isAuthError` in `src/lib/auth-errors.ts` for the exact shape it accepts.

### 6. Realtime reload on SUBSCRIBED

- Create `apps/web/src/lib/thread-subscription.ts` exporting `subscribeToThread(supabase: SupabaseClient, conversationId: string, onRow: (row: MessageRow) => void): () => void`:
  - gets the session (as today), sets realtime auth, creates the `message:${conversationId}` channel with the INSERT `postgres_changes` handler calling `onRow`, and calls `.subscribe((status) => { if (status === "SUBSCRIBED") void reload(); })`;
  - `reload()` selects `id, role, content, created_at, client_message_id, reply_to_message_id` from `message` for the conversation ordered by `created_at`, `id`, and calls `onRow` for each row when there is no error (rows already in the thread are no-ops in the reducer; a pending send is matched by `client_message_id`);
  - honors cancellation (no reload, no `onRow` after the returned cleanup ran) and removes the channel on cleanup.
  - Realtime-js invokes the subscribe callback with `SUBSCRIBED` on the first join and on every rejoin after a reconnect, so one handler covers both.
- `chat-thread.tsx`: the effect becomes `useEffect(() => subscribeToThread(createClient(), conversationId, (row) => dispatch({ type: "received", row })), [conversationId]);` keeping the comment that Realtime is an external system and RLS applies to both inserts and the reload. Reads from the client are allowed (only writes must go through server actions).
- Create `apps/web/src/lib/thread-subscription.unit.test.ts` with a fake client: `auth.getSession` resolves a session; `realtime.setAuth` is a spy; `channel()` returns an object whose `on()` records the handler and returns itself and whose `subscribe(cb)` records `cb`; `from("message")` is a chainable query answering given rows. Cases:
  - before SUBSCRIBED nothing is loaded; calling the recorded callback with `"SUBSCRIBED"` loads once and passes each row to `onRow`; a second `"SUBSCRIBED"` (reconnect) loads again; `"CHANNEL_ERROR"`/`"TIMED_OUT"` do not load;
  - an INSERT payload passed to the recorded handler reaches `onRow`;
  - after cleanup, a late SUBSCRIBED does nothing and `removeChannel` was called.
- Add a reducer test in `src/lib/chat-thread.unit.test.ts` if not already covered: a reload that re-delivers rows already in the thread plus one missed assistant row yields no duplicates and `replyIndicator` returns `null` (so "Typing..." clears).

### 7. Deleted-unit history and /chats errors

- `apps/web/src/app/chats/page.tsx`: take `{ data: units, error, status }` from `get_public_unit` and `return failOnDbError(...)` on error (inside `Promise.all` map: collect results then fail on the first error, or await sequentially; keep it simple). For a row with no unit (null `property_unit_id` or no public row), render `<Link href={`/chats/${conversation.id}`}>Unit no longer listed</Link>`.
- Create `apps/web/src/app/chats/[conversationId]/page.tsx` (server component):
  - `isUuid(conversationId)` else `notFound()`; `getUser()`, no user redirects to `/login?next=/chats/<id>` (the proxy normally does this first);
  - `loadGuestProfile`; no guest is `notFound()`;
  - select `id, property_unit_id` from `conversation` with `.eq("id", conversationId).eq("guest_id", guest.id).maybeSingle()`; error through `failOnDbError`; no row is `notFound()`;
  - `property_unit_id` not null: `redirect(`/stay/${property_unit_id}`)` (the stay page owns live threads);
  - otherwise load the messages (same select and order as the stay page, error through `failOnDbError`) and render `<main><h1>My chats</h1><p>Unit no longer listed</p><ChatThread conversationId=... initialMessages=... canSend={false} /><p>{CHAT_OFF_TEXT}</p></main>`.
- `/stay/[unitId]` keeps `notFound()` for an unknown unit (no change).
- Create `apps/web/src/app/chats/page.unit.test.ts`: mocks for `@/lib/supabase/server`, `@/lib/profiles`, `next/headers`, `next/navigation`. Cases: a `get_public_unit` auth error leads to the session-expired redirect (fails before the fix); a conversation with a null unit renders a link to `/chats/<id>`; a live unit links to `/stay/<unitId>` with "property name, unit name".
- Create `apps/web/src/app/chats/[conversationId]/page.unit.test.ts`: deleted unit renders the history messages, `CHAT_OFF_TEXT` and no Send button; a conversation with a unit redirects to `/stay/<unitId>`; unknown or other guest's id is a 404; a bad uuid is a 404; an auth error on the conversation or message query leads to the session-expired redirect. `ChatThread` is a client component: mock `@/lib/supabase/client` (or `@/lib/thread-subscription`) so the module imports cleanly under `renderToStaticMarkup`, as the stay page test does with actions.

### 8. Agent test: facts come from the conversation's unit

- In `apps/guest-communication-agent/tests/tenant-agent/agent-db.unit.test.ts`, add `it("loads the facts of the conversation's own unit", ...)` using `fakeClient`: two conversations of one guest on one property, conversation 1 points at "Sea View Apartment", conversation 2 at "Garden Apartment"; the fake answers `conversation` by the `id` filter and `property_unit` by the `id` filter. `load()` for conversation 2 returns `unitName: "Garden Apartment"` and the `property_unit` query was filtered by the Garden id; conversation 1 returns Sea View. No production change in `agent-db.ts` is expected; if the existing `storeFor()` helper cannot take per-conversation ids, extend the helper minimally.

### 9. Documentation

- `docs/design/multi-tenant.md`: D2 `conversation` row ("one thread per guest per unit, kept forever; `property_id` stays for the composite foreign keys and the host inbox; a deleted unit leaves the thread read-only"), the UNIQUE table row becomes `conversation (guest_id, property_unit_id)` / "more than one thread per guest per unit", D3 paragraph: the server finds or creates the conversation by unit and **UNIQUE (`guest_id`, `property_unit_id`)** stops two racing first messages from creating two threads.
- `supabase/app_docs/guest-conversation-agent-rls.md`: new section "One conversation per guest per unit (migration <timestamp>_conversation_per_unit)" with the UNIQUE, the null rule, the guard function, `ensure_conversation`'s new conflict target; add the new test file to the Tests list; fix any "per property" wording.
- `apps/web/app_docs/login.md`: `ensure_conversation` is idempotent on `conversation (guest_id, property_unit_id)`; `/chats` links a deleted unit's thread to `/chats/<conversationId>`.
- `apps/web/app_docs/guest-messages.md`: the stay page finds the thread by unit; the Realtime reload on every SUBSCRIBED (`src/lib/thread-subscription.ts`); the read-only history at `/chats/[conversationId]` for a deleted unit; the error routing.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: an "Accepted behavior" note: two quick guest messages may get two replies; each run (concurrency 1 per conversation) loads the thread including the previous reply, so the second reply is coherent; the "newest message" check at the start still merges messages that were waiting in the queue. Also note the facts come from the conversation's unit, which is now the page's unit.
- `docs/conditional-docs.md`: add to the `apps/web/app_docs/guest-messages.md` conditions "When changing `/chats/[conversationId]` (read-only history of a deleted unit) or the Realtime reload"; add to the supabase `guest-conversation-agent-rls.md` conditions "When relying on the conversation UNIQUE (one per guest per unit)".
- No em-dashes anywhere (the last validation command greps the changed paths for them).

### 10. Browser review (no E2E suite exists)

- The profile says E2E is none and the web dev server stays off, so there is no browser spec. The reviewer checks from the diff and the tests. When E2E exists, the paths that show the fix are: `/stay/5eed0000-0000-4000-8000-000000000021` and `/stay/5eed0000-0000-4000-8000-000000000022` (two separate threads for one guest once both have chat on), `/chats` (a deleted unit row links to `/chats/<id>`), `/chats/<id>` (read-only history with "Chat is not available for this unit right now.", no message box), desktop viewport is enough.

### 11. Run the Validation Commands

- Run every command below and fix anything that fails without weakening a test, type, rule or policy.

## Test Coverage

- pgTAP `supabase/tests/conversation_per_unit.test.sql`: same guest same unit gives one conversation, same guest two units of one property gives two, another guest on the same unit gets their own, the `(guest_id, property_unit_id)` UNIQUE and the duplicate guard. Catches a thread shared across units; fails on the unfixed schema (two units return one id, guard function missing).
- pgTAP updates in `ensure_conversation.test.sql` and `conversation.test.sql`: assert the new UNIQUE instead of the old one.
- Vitest unit `apps/web/src/app/stay/[unitId]/page.unit.test.ts`: Garden and Sea View pages show separate threads (fails before: lookup by property) and an auth error on the conversation or message query redirects to session-expired (fails before: errors ignored).
- Vitest unit `apps/web/src/lib/thread-subscription.unit.test.ts`: reload on SUBSCRIBED and on each re-SUBSCRIBED with a mocked channel (fails before: no status callback).
- Vitest unit `apps/web/src/app/chats/page.unit.test.ts` and `apps/web/src/app/chats/[conversationId]/page.unit.test.ts`: auth error on `/chats` redirects; deleted unit shows history read-only with the chat-off note.
- Vitest unit `apps/guest-communication-agent/tests/tenant-agent/agent-db.unit.test.ts`: the load step's facts come from the conversation's own unit (guards the agent side of the per-unit contract).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - start (or reuse) this project's local Docker database.
- `yarn supabase db reset` - rebuild the local database from the migrations, including the new one (proves the guard passes on the seed and the migration applies).
- `yarn supabase test db` - pgTAP; run once after step 2 to see the new test fail, then after step 4 to see all pass.
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of the new route, helper and tests.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused export (for example the old helpers, or an unused export of `thread-subscription.ts`).
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - Vitest unit tests, and the integration tests against the running local Supabase (`guest-messages.integration.test.ts` still opens and finds a conversation by unit).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - Next builds, including the new `/chats/[conversationId]` route.
- `grep -rn "$(printf '\342\200\224')" docs supabase/app_docs supabase/migrations supabase/tests apps/web/src apps/web/app_docs apps/guest-communication-agent/app_docs specs/issue-44-* || true` - must print nothing (no em-dashes).

## Notes

- No new dependency.
- Never edit an applied migration; the old `ensure_conversation` definitions stay as history and are replaced with `create or replace` in the new migration.
- Existing local rows already have a unit, so no data change is needed; the guard only protects a database where duplicates were somehow created.
- `conversation.property_id` stays: it backs `conversation_property_fkey` and `conversation_property_unit_fkey` and the host inbox by property. The existing indexes on `(tenant_id, property_id[, property_unit_id])` stay.
- The guest RLS policies already key off `property_unit_id` (`unit_chat_available`), so no policy changes; nulls in the new UNIQUE are fine because `message_insert_guest` refuses posts into a unitless thread.
- Accepted (no change): two quick guest messages may get two replies; documented in the agent app doc.
- Commits: Conventional Commits with the workspace as scope: `db` for `supabase/`, `web` for `apps/web`, `guest-communication-agent` for the agent test and doc; no scope for `docs/`, `specs/` or a multi-workspace commit.
