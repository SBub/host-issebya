# Feature: M1.2 Guest sends a message, saved once, shown live

## Metadata

issue_number: `28`
adw_id: `595c6452`
issue_json: `{"number":28,"title":"M1.2 Guest sends a message, saved once, shown live","body":"Blocked by #30. Goal (M1.2, second slice of the M1 walking skeleton): a logged-in guest types a message on /stay/[unitId], it is saved exactly once even when the browser retries, and it appears live in the thread. No agent reply yet (M1.3). See docs/design/multi-tenant.md D3. Scope: 1 message box for a guest with a conversation, hidden when chat is not available or the user is a member of the tenant; 2 client_message_id made with crypto.randomUUID() on Send and reused on every retry; 3 server action sendMessage(conversationId, clientMessageId, content) with the user's session, tenant_id from the conversation row, insert ON CONFLICT (conversation_id, client_message_id) DO NOTHING then select (prefer a security invoker SQL function send_guest_message), returns id and created_at; 4 pending state: sending, sent, not sent retry with the same id; 5 Realtime for message (supabase_realtime publication), subscribe to inserts of this conversation only, RLS applies to Realtime, a second tab sees the message; 6 no Inngest event, agent call or usage row; 7 read-only history when chat is off with the note 'Chat is not available for this unit right now.' and no message box, update page.unit.test.ts, a member still sees 'This is your property'. Acceptance: pgTAP idempotency, function returns the same row, other guest cannot insert or read, refused when chat off or member; integration sendMessage twice same id gives one message, two ids two messages; Realtime subscriber as another guest receives nothing; web tests for pending, sent, retry, retry reuses id; web test chat off with conversation shows history, note, no box; all tests and build pass."}`

## Feature Description

The second slice of the M1 walking skeleton (`docs/design/multi-tenant.md` section 9, message
flow D3). Today `/stay/[unitId]` shows a guest's thread with a disabled textarea and the text
"Chat arrives in M1". This feature makes the message box real:

- A guest who has a conversation (after "Chat with us") types a message and presses Send. The
  browser makes a `client_message_id` with `crypto.randomUUID()`, shows the message at once as
  "Sending...", and calls a server action.
- The server action calls a new security invoker SQL function `public.send_guest_message` as the
  logged-in user. It reads `tenant_id` from the conversation row, inserts the guest message with
  `ON CONFLICT (conversation_id, client_message_id) DO NOTHING` and returns the stored row, so a
  retry with the same id returns the same message instead of a duplicate or an error. RLS
  (`message_insert_guest`, issue #24) stays the guard.
- On a network or server failure the message shows "Not sent." with a Retry button; the retry
  reuses the same `client_message_id`.
- `public.message` joins the `supabase_realtime` publication. The page subscribes to inserts of
  this conversation only; Realtime applies RLS, so a guest only ever receives rows of their own
  conversations. A second tab shows the new message without a reload.
- When the guest already has a conversation but chat is no longer available (chat turned off,
  plan `free`), the page shows the past messages read-only with the note "Chat is not available
  for this unit right now." and no message box. A tenant member still sees "This is your
  property".

No Inngest event, no agent call and no usage row in this slice (M1.3 adds the reply).

## User Story

As a guest of a host's property
I want to type a message on the unit page and see it appear in my thread at once and in every tab
So that I can talk to the host's assistant without duplicates when my connection retries

## Problem Statement

The guest thread on `/stay/[unitId]` is read-only and the message box is a disabled placeholder.
There is no write path for guest messages from the web app, no protection in the app against a
browser retry creating a second message (the UNIQUE exists, but nothing uses it as an
insert-or-return), no live delivery of new rows, and the page hides an existing thread entirely as
soon as chat is turned off, so a guest loses sight of their own history.

## Solution Statement

- Database (one new migration): `public.send_guest_message(conversation_id uuid,
client_message_id uuid, content text) returns public.message`, `language plpgsql`,
  `security invoker`, `set search_path = ''`. It (1) returns the caller's existing row for
  (`conversation_id`, `client_message_id`) when there is one, (2) otherwise reads `tenant_id` from
  the conversation row the caller can see (42501 when none), (3) inserts
  `role = 'guest'` with `ON CONFLICT (conversation_id, client_message_id) DO NOTHING`, (4) selects
  and returns the row. RLS `message_insert_guest` decides whether the insert is allowed (chat
  available, not a member, own conversation); the function adds no rule of its own. Execute is
  revoked from `public` and `anon`, granted to `authenticated`. The same migration runs
  `alter publication supabase_realtime add table public.message;`.
- Web, server: `sendGuestMessage(supabase, input)` in `src/lib/guest-messages.ts` validates the
  ids (`isUuid`) and the content (trimmed, 1 to 4000 characters, the guest CHECK), calls the RPC
  and maps the result to `{ status: "sent", id, createdAt }` or `{ status: "refused" }` (42501,
  bad input); any other error throws. The server action `sendMessage(conversationId,
clientMessageId, content)` in `src/app/stay/[unitId]/actions.ts` wraps it with the session
  client from `@/lib/supabase/server`. Splitting the logic from the action lets the integration
  test call the same code with a real logged-in client (the action itself needs Next's
  `cookies()`).
- Web, browser: a pure state module `src/lib/chat-thread.ts` (reducer plus a `deliver` helper)
  holds pending, sent, failed and refused messages, merges Realtime rows (dedupe by `id` and by
  `client_message_id`) and keeps order. A client component
  `src/app/stay/[unitId]/chat-thread.tsx` renders the thread, the message box (only when it may
  send), and subscribes to Realtime with a new browser client `src/lib/supabase/client.ts`
  (`createBrowserClient` from `@supabase/ssr`, anon key and the user's session only).
- Web, page: `page.tsx` loads the guest's conversation whenever the user is logged in and not a
  member of the tenant (no longer only when chat is available). `stayChatView` gains a `history`
  view (not own, chat off, has conversation) and a `CHAT_OFF_TEXT` constant.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repository conventions (yarn only, conventional commits, lefthook).
- `.adw/project.md` - profile: commands, ports, protected actions (never a hosted Supabase, never
  edit an applied migration, never the service role key in `apps/web/src`, no em-dashes).
- `docs/design/multi-tenant.md` - D3 (guest message flow, `client_message_id`, ON CONFLICT DO
  NOTHING, `tenant_id` from the conversation row) and section 9 "Hosts and guests" (members never
  chat on their own units, chat availability).
- `docs/conditional-docs.md` - documentation index; gets the new entry.
- `supabase/app_docs/guest-conversation-agent-rls.md` - message policies, append-only messages,
  idempotency UNIQUEs, `message_insert_guest` re-check from #24; read before touching messages.
- `supabase/app_docs/tenant-core-schema.md` - pgTAP isolation test conventions and helpers.
- `apps/web/AGENTS.md` - web rules: anon key and session only, every write through a server
  action calling an RPC as the user, never send `tenant_id` from the browser, `isUuid` before
  Postgres, `supabaseEnv()` at call time, `@/` imports only (also in `vi.mock`), integration tests
  local only and skipped when Supabase is down.
- `apps/web/app_docs/login.md` - the `/stay/[unitId]` page, `ensure_guest`, `ensure_conversation`,
  `get_public_unit.chat_available`, demo seed.
- `apps/web/app_docs/host-content-edits.md` - the `/stay/[unitId]` page fields.
- `apps/web/app_docs/absolute-imports.md` - import path rule.
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - `public.message` columns,
  `message_conversation_id_client_message_id_key`, `message_guest_has_client_message_id`.
- `supabase/migrations/20261210205602_guest_conversation_rls.sql` - `message_select_guest`,
  revoked update and delete on `message`.
- `supabase/migrations/20261213154207_close_guest_side_holes.sql` - `created_at = now()`,
  `read_at is null`, content length CHECK (guest 1 to 4000), `turn_messages` dropped.
- `supabase/migrations/20261214122144_guest_message_insert_rechecks_chat.sql` - current
  `message_insert_guest` (chat available, not a member, unit not null).
- `supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql` -
  `ensure_conversation`, the model for a security invoker insert-or-return function and its
  grants.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants()`, `tests.authenticate_as`,
  `tests.authenticate_as_anon`, `tests.clear_authentication`.
- `supabase/tests/guest_message_chat_rules.test.sql`, `supabase/tests/ensure_conversation.test.sql`,
  `supabase/tests/chat_availability.test.sql` - patterns for refusals, idempotency and function
  security assertions (`prosecdef`, `proconfig`, `has_function_privilege`).
- `supabase/config.toml` - `[realtime] enabled = true`; ports 5453x stay as they are.
- `apps/web/src/app/stay/[unitId]/page.tsx` - the page to change.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts` - page render tests to update.
- `apps/web/src/app/stay/[unitId]/actions.ts` and `actions.unit.test.ts` - `startChat`; add
  `sendMessage` and its tests.
- `apps/web/src/lib/stay-view.ts` and `stay-view.unit.test.ts` - view decision to extend.
- `apps/web/src/lib/supabase/server.ts`, `apps/web/src/lib/env.ts` - session client and env.
- `apps/web/src/lib/uuid.ts` - `isUuid`.
- `apps/web/src/testing/fake-supabase.ts` - scripted client for unit tests (has no `rpc`; tests
  that need one mock `@/lib/supabase/server` like `actions.unit.test.ts` does).
- `apps/web/tests/integration/local-supabase.ts`, `demo-seed.ts`, `login.integration.test.ts` -
  integration helpers (`localSupabase`, `loginWithOtp`, `anonClient`, `DEMO_SEED.chatUnitId`,
  the `requireDemoSeed` pattern).
- `apps/web/vitest.config.ts` - node environment, test file globs (no DOM: component behaviour is
  tested through pure state logic and server rendering).
- `apps/web/package.json` - `@supabase/ssr` 0.12.7 and `@supabase/supabase-js` 2.110.7 are
  already present; no new dependency.

### New Files

- `supabase/migrations/<timestamp>_guest_send_message_realtime.sql` - created with
  `yarn supabase migration new guest_send_message_realtime`: `send_guest_message` plus the
  publication change.
- `supabase/tests/send_guest_message.test.sql` - pgTAP for the function, idempotency, refusals and
  the publication.
- `apps/web/src/lib/guest-messages.ts` and `guest-messages.unit.test.ts` - `sendGuestMessage`,
  input validation and result mapping.
- `apps/web/src/lib/chat-thread.ts` and `chat-thread.unit.test.ts` - thread state: reducer,
  `deliver`, status texts.
- `apps/web/src/lib/supabase/client.ts` - browser Supabase client (anon key plus session cookies).
- `apps/web/src/app/stay/[unitId]/chat-thread.tsx` - client component: thread list, message box,
  retry, Realtime subscription.
- `apps/web/tests/integration/guest-messages.integration.test.ts` - `sendGuestMessage` idempotency
  and Realtime isolation against the local Supabase.
- `apps/web/app_docs/guest-send-message.md` - feature doc.

## Implementation Plan

### Phase 1: Foundation

Database first: the migration with `send_guest_message` and the publication change, and its
pgTAP file. Everything in the web app depends on the RPC and on Realtime delivering `message`
inserts.

### Phase 2: Core Implementation

Web logic with no React: `sendGuestMessage` (server side) and the thread state module (browser
side), each with unit tests. Then the server action `sendMessage`, the browser client and the
`ChatThread` client component.

### Phase 3: Integration

Wire `ChatThread` into `page.tsx`, add the `history` view, update the page and view tests, add the
integration test against local Supabase, then documentation and the full validation run.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before coding

- Read `apps/web/AGENTS.md`, `supabase/app_docs/guest-conversation-agent-rls.md` (sections
  "Policy shape", "Guest message insert re-checks chat", "Tests") and D3 in
  `docs/design/multi-tenant.md`.

### 2. Migration: `send_guest_message` and Realtime

- Run `yarn supabase migration new guest_send_message_realtime` (never edit an existing
  migration).
- Header comment: issue #28, D3; what the function does; that RLS `message_insert_guest` remains
  the only rule (chat availability, membership, own conversation); that adding `message` to the
  publication is safe because Realtime evaluates `message_select_guest` / `message_select_member` /
  `message_select_agent` for each subscriber, and that `message_turn` is deliberately not added.
- Function, modelled on `ensure_conversation`:
  ```sql
  create function public.send_guest_message(
    conversation_id uuid, client_message_id uuid, content text
  )
  returns public.message
  language plpgsql
  security invoker
  set search_path = ''
  as $$
  declare
    v_tenant uuid;
    v_row public.message;
  begin
    if (select auth.uid()) is null then
      raise exception 'send_guest_message requires a logged-in user' using errcode = '42501';
    end if;

    -- A retry of a message that is already stored returns it, even if chat went off since.
    select * into v_row from public.message m
    where m.conversation_id = send_guest_message.conversation_id
      and m.client_message_id = send_guest_message.client_message_id;
    if found then
      return v_row;
    end if;

    -- tenant_id comes from the conversation row (only the caller's own threads are visible to a
    -- guest; a member's view is refused by the insert policy below).
    select c.tenant_id into v_tenant from public.conversation c
    where c.id = send_guest_message.conversation_id;
    if v_tenant is null then
      raise exception 'conversation not found' using errcode = '42501';
    end if;

    insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values (v_tenant, send_guest_message.conversation_id, 'guest', send_guest_message.content,
      send_guest_message.client_message_id)
    on conflict (conversation_id, client_message_id) do nothing;

    select * into v_row from public.message m
    where m.conversation_id = send_guest_message.conversation_id
      and m.client_message_id = send_guest_message.client_message_id;
    return v_row;
  end;
  $$;

  revoke all on function public.send_guest_message(uuid, uuid, text) from public, anon;
  grant execute on function public.send_guest_message(uuid, uuid, text) to authenticated;

  alter publication supabase_realtime add table public.message;
  ```
- Notes for the implementer: the pre-select uses `message_select_guest`, so it only ever finds the
  caller's own row; `created_at` takes its default `now()` (the policy requires `= now()`);
  qualify every column (`m.`, `c.`) because the parameter names equal column names.
  `ON CONFLICT DO NOTHING` needs no SELECT policy, and RLS WITH CHECK runs before the conflict
  check, so a new id is refused with 42501 when the policy fails.
- Add a `comment on function` line in the style of the existing migrations.

### 3. pgTAP: `supabase/tests/send_guest_message.test.sql`

- `begin; select plan(N); select tests.seed_two_tenants();` then
  `update public.tenant set plan = 'pro'; update public.property_unit set chat_enabled = true;`
  and a temporary `ids` table granted to `authenticated` (as in `ensure_conversation.test.sql`).
- Function shape: `prosecdef` is false and `proconfig` holds `search_path=""`;
  `not has_function_privilege('anon', 'public.send_guest_message(uuid, uuid, text)', 'execute')`;
  `has_function_privilege('authenticated', ..., 'execute')`.
- Publication: `public.message` is in `pg_publication_tables` for `supabase_realtime`;
  `public.message_turn` is not.
- As guest X (`...00d1`), conversation A (`...0004-00000000000a`): call the function twice with the
  same client id; both returned ids are equal; `count(*)` for that client id is 1; returned
  `tenant_id` is tenant A and `role` is `guest`.
- A plain `insert ... on conflict (conversation_id, client_message_id) do nothing` twice with the
  same client id leaves exactly one row (the acceptance "inserted twice gives one row"), and a
  plain insert without ON CONFLICT on that pair throws `23505`.
- Two different client ids give two rows.
- Guest Y (`...00d2`): calling the function on conversation A throws `42501`; a plain insert into
  conversation A throws `42501`; guest Y reads 0 rows of conversation A; guest Y's call with guest
  X's existing client id returns nothing of X's (throws `42501`, since the pre-select finds no
  visible row and the conversation is invisible).
- Chat off on unit A (as postgres, then back to guest X): a new client id throws `42501`; a retry
  with an already stored client id returns the stored row (same id). Restore chat.
- Free plan on tenant A: a new client id throws `42501`. Restore `pro`.
- Guest X made staff of tenant A: a new client id throws `42501`. Remove the membership.
- Empty content (`''`) throws `23514` (content length CHECK).
- `tests.authenticate_as_anon()`: calling the function throws `42501` (no execute privilege).
- Final count: conversation A holds exactly the seeded rows plus the accepted inserts.
- `select * from finish(); rollback;`

### 4. Run the database checks

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`; fix until green.

### 5. `src/lib/guest-messages.ts` and its unit test

- Export `GUEST_MESSAGE_MAX_LENGTH = 4000`, type `SendMessageResult =
{ status: "sent"; id: string; createdAt: string } | { status: "refused" }`, and
  `sendGuestMessage(supabase: SupabaseClient, input: { conversationId: string;
clientMessageId: string; content: string }): Promise<SendMessageResult>`.
- Return `refused` without calling Postgres when either id fails `isUuid` or the trimmed content
  is empty or longer than 4000; send the trimmed content.
- `supabase.rpc("send_guest_message", { conversation_id, client_message_id, content })`; error
  code `42501` maps to `refused`; any other error throws `Could not send the message: ...`; a
  returned row maps to `sent` with `id` and `created_at`.
- `guest-messages.unit.test.ts`: a minimal object with an `rpc` spy cast to `SupabaseClient`.
  Cases: bad conversation id, bad client id, blank content, 4001 characters each return
  `refused` with no RPC call; the RPC receives the exact ids and trimmed content (never a
  `tenant_id`); 42501 gives `refused`; another code throws; success returns id and createdAt.

### 6. `src/lib/chat-thread.ts` and its unit test

- Types: `MessageRow = { id: string; role: string; content: string; created_at: string;
client_message_id: string | null }`; `ThreadMessage = { key: string; id: string | null;
clientMessageId: string | null; role: string; content: string; createdAt: string | null;
status: "sent" | "sending" | "failed" | "refused" }`.
- `initialThread(rows: MessageRow[]): ThreadMessage[]` (all `sent`, key = id).
- `threadReducer(state, action)` with actions:
  - `queued { clientMessageId, content }`: append a `sending` guest message, key =
    `clientMessageId`;
  - `sent { clientMessageId, id, createdAt }`: mark it `sent` with id and createdAt, unless a
    Realtime row already added that id (then drop the duplicate pending entry);
  - `failed { clientMessageId }` and `refused { clientMessageId }`: set the status;
  - `retry { clientMessageId }`: back to `sending`, same `clientMessageId`;
  - `received { row: MessageRow }`: ignore when a message with that `id` exists; when a pending
    message has the same `client_message_id`, mark it `sent`; otherwise insert it.
  - Order: `sent` messages by `createdAt` then `id`, unsent ones after them in queue order.
- `deliver(message, send): Promise<ThreadAction>` where
  `send: (clientMessageId: string, content: string) => Promise<SendMessageResult>`: calls `send`
  with the message's own `clientMessageId`; `sent` maps to the `sent` action, `refused` to
  `refused`, a rejected promise to `failed`.
- `STATUS_TEXT`: `sending` "Sending...", `failed` "Not sent.", `refused` "Not sent: chat is not
  available for this unit right now." (`sent` has none). Export a `RETRY_TEXT = "Retry"`.
- `chat-thread.unit.test.ts` (the web tests the issue asks for): queued shows `sending`; `sent`
  turns it normal with the server id; a rejected send gives `failed`; `retry` keeps the same
  `clientMessageId` and `deliver` after a retry calls `send` with that same id (spy asserts both
  calls got the identical id); two queued messages have different ids; a Realtime `received` row
  for an unknown id is inserted in `created_at` order; a duplicate `received` (same id twice, or
  echo of the own pending message by `client_message_id`) leaves one entry; `sent` after the echo
  leaves one entry.

### 7. Server action `sendMessage`

- In `src/app/stay/[unitId]/actions.ts` add
  `export async function sendMessage(conversationId: string, clientMessageId: string,
content: string): Promise<SendMessageResult>`: `createClient()` from `@/lib/supabase/server`,
  `auth.getUser()`, no user returns `refused`; otherwise `sendGuestMessage(supabase, ...)`. No
  `revalidatePath` (the thread updates through state and Realtime), no Inngest, no usage row.
- Extend `actions.unit.test.ts`: the mock's `rpc` also answers `send_guest_message` from a
  scripted state; assert the RPC parameters are exactly `conversation_id`, `client_message_id`,
  `content`; `refused` on 42501; throws on other errors; `refused` without a user (make
  `getUser` scriptable).

### 8. Browser client `src/lib/supabase/client.ts`

- `createClient()` returning `createBrowserClient(url, anonKey)` from `@supabase/ssr` with
  `supabaseEnv()` read inside the function. Comment: anon key plus the session cookies set by the
  server client; never the service role key.

### 9. Client component `src/app/stay/[unitId]/chat-thread.tsx`

- `"use client"`. Props: `conversationId: string`, `initialMessages: MessageRow[]`,
  `canSend: boolean`.
- `useReducer(threadReducer, initialMessages, initialThread)`.
- List: each message `role: content`, plus `STATUS_TEXT[status]` when present and a
  `RETRY_TEXT` button for `failed`. "No messages yet." when empty.
- When `canSend`: a form with a `<textarea aria-label="Message" maxLength={4000}>` and a Send
  button. On submit (event handler, not an effect): trim, skip empty,
  `const clientMessageId = crypto.randomUUID()`, dispatch `queued`, clear the box, then
  `dispatch(await deliver(message, (id, text) => sendMessage(conversationId, id, text)))`. Retry
  dispatches `retry` and calls `deliver` with the stored message (same id).
- Realtime (one `useEffect`, an external system): browser client, `auth.getSession()`, then
  `realtime.setAuth(session.access_token)`, then
  `channel(\`message:${conversationId}\`).on("postgres_changes", { event: "INSERT",
  schema: "public", table: "message", filter: \`conversation_id=eq.${conversationId}\` },
  (payload) => dispatch({ type: "received", row: payload.new as MessageRow })).subscribe()`;
cleanup `removeChannel`. Subscribe in both the sending and the read-only view (agent replies in
  M1.3 arrive the same way).
- Import paths with `@/` only.

### 10. View decision and the page

- `src/lib/stay-view.ts`: add `"history"` to `StayChatView` and
  `export const CHAT_OFF_TEXT = "Chat is not available for this unit right now.";`. Rule: own, then
  chat off with a conversation is `history`, chat off without is `none`, then `thread`, `start`.
- `stay-view.unit.test.ts`: the row `{ isOwnUnit: false, chatAvailable: false,
hasConversation: true }` now expects `history`; assert the `CHAT_OFF_TEXT` wording.
- `page.tsx`: load the guest and conversation when `user && !ownUnit` (drop the
  `unit.chat_available` condition); select messages with
  `id, role, content, created_at, client_message_id` ordered by `created_at` then `id`. Replace
  the disabled placeholder with `<ChatThread conversationId initialMessages canSend />`:
  `thread` renders it with `canSend` true under "Your conversation"; `history` renders it with
  `canSend` false plus `<p>{CHAT_OFF_TEXT}</p>`. Remove the "Chat arrives in M1" texts. `own`,
  `none` and `start` unchanged.
- Note: a deleted unit makes `get_public_unit` return no row, so `/stay/[unitId]` is a 404 for it
  and cannot show history there; the guest still sees the thread in `/chats`. The database side
  of the deleted-unit rule (no new guest message) is already covered by #24 tests.

### 11. Update `page.unit.test.ts`

- Mock `@/app/stay/[unitId]/actions` with `{ startChat: vi.fn(), sendMessage: vi.fn() }`.
- Messages fixture gains `created_at` and `client_message_id`.
- "shows the guest's thread when chat is available": also contains `<textarea` and a Send button,
  not `disabled`, not "Chat arrives in M1", not `CHAT_OFF_TEXT`.
- Replace "shows no chat when chat is off, even for a guest with a conversation" with "shows past
  messages read-only when chat is off": contains "Hello A" and `CHAT_OFF_TEXT`, no `<textarea`,
  no Send button, no "Chat with us"; `state.queried` contains `conversation` and `message`.
- New: chat off and a guest without a conversation shows neither the note's thread nor "Chat with
  us" nor a textarea.
- Member test unchanged (still no guest, conversation or message reads, still
  `OWN_PROPERTY_TEXT`).

### 12. Integration test `tests/integration/guest-messages.integration.test.ts`

- Same skip pattern as `login.integration.test.ts` (`localSupabase()`, `describe.skipIf(!env)`),
  same `requireDemoSeed` check, fresh guest emails, anon key and real sessions only.
- Guest 1: `ensure_guest`, `ensure_conversation(DEMO_SEED.chatUnitId)`.
- `sendGuestMessage(guest1, { conversationId, clientMessageId: a, content })` twice: both `sent`,
  same `id` and `createdAt`; `from("message").select("id").eq("client_message_id", a)` returns one
  row. Two different ids return two different ids and two rows.
- Realtime isolation: guest 2 logs in and runs `ensure_guest`. Both guest 1 (positive control)
  and guest 2 set `realtime.setAuth(access_token)` and subscribe to INSERTs on `message` with
  filter `conversation_id=eq.<guest 1's conversation>`; wait for both `SUBSCRIBED`. Guest 1 sends
  a new message; wait (polling up to 10 s) until the control channel received it; then wait a
  further 2 s and assert guest 2 received nothing. Without the control the test could pass
  because Realtime is simply off. Remove both channels in `finally`.
- Guest 2 also reads 0 rows of guest 1's conversation and `sendGuestMessage(guest2, ...)` on it
  returns `refused`.
- Messages are append-only and live in the local demo tenant; no cleanup (same as the existing
  login integration test's conversations).

### 13. Documentation

- New `apps/web/app_docs/guest-send-message.md`: the flow (browser id, action, RPC, Realtime),
  states and texts, `send_guest_message` contract (pre-select, 42501 cases), the publication and
  why RLS covers Realtime, read-only history, the deleted-unit 404 note, tests and how to run them.
- Append to `supabase/app_docs/guest-conversation-agent-rls.md` a short section "Guest send and
  Realtime (migration <timestamp>)" pointing to the web doc.
- `docs/conditional-docs.md`: append under `## apps/web` an entry for
  `apps/web/app_docs/guest-send-message.md` with conditions: when changing the guest message box,
  `sendMessage` or `send_guest_message`; when subscribing to Realtime or changing the
  `supabase_realtime` publication; when changing what `/stay/[unitId]` shows with chat off. Add a
  one-line pointer under `## supabase` for `send_guest_message` and the publication.
- No em-dashes anywhere.

### 14. Browser review (no E2E suite)

- The profile says E2E is none and the `web` dev server stays off until E2E exists, so there is no
  spec and no screenshot step. The reviewer checks from the diff, the plan and the test output:
  `page.unit.test.ts` (thread with an enabled box; history with the note and no box; member),
  `chat-thread.unit.test.ts` (sending, sent, not sent, retry with the same id) and the
  integration test (idempotency and Realtime isolation).

### 15. Run the validation commands

- Run every command under `Validation Commands`; all must pass.

## Testing Strategy

### Unit Tests

- `src/lib/chat-thread.unit.test.ts`: reducer and `deliver` (pending, sent, failed, refused,
  retry reusing the id, Realtime merge, dedupe, order).
- `src/lib/guest-messages.unit.test.ts`: validation, RPC parameters, error mapping.
- `src/app/stay/[unitId]/actions.unit.test.ts`: `sendMessage` uses the session client and the
  RPC, maps results, refuses without a user.
- `src/lib/stay-view.unit.test.ts`: `history` view and `CHAT_OFF_TEXT`.
- `src/app/stay/[unitId]/page.unit.test.ts`: server render of thread, history, none, own.

### Test Coverage

- pgTAP `supabase/tests/send_guest_message.test.sql`: catches a missing or definer function, a
  retry creating a second row or returning another row, another guest inserting or reading,
  inserts allowed with chat off, free plan or membership, and `message` missing from (or
  `message_turn` added to) the Realtime publication. Fails today: the function and publication
  entry do not exist.
- Integration `apps/web/tests/integration/guest-messages.integration.test.ts`: catches
  `sendGuestMessage` not being idempotent through the real API and a Realtime subscriber from
  another guest receiving rows of a foreign conversation. Fails today: the module does not exist
  and `message` is not published.
- Unit `src/lib/chat-thread.unit.test.ts`: catches a retry minting a new `client_message_id`,
  wrong pending, sent or retry states, and duplicates when the Realtime echo and the action
  result both arrive. Fails today: the module does not exist.
- Unit `src/lib/guest-messages.unit.test.ts` and `actions.unit.test.ts`: catch bad ids or content
  reaching Postgres, a `tenant_id` sent from the app, and 42501 surfacing as a crash.
- Unit `page.unit.test.ts` and `stay-view.unit.test.ts`: catch the page hiding history when chat is
  off, showing a message box in the read-only view, and the box missing in the normal thread.
  Fails today: the page hides the conversation when chat is off and renders a disabled box.

### Edge Cases

- Retry after the first attempt was actually saved (response lost): same row returned, also when
  chat was turned off in between (pre-select).
- The same `client_message_id` in a different conversation: separate rows (UNIQUE is per
  conversation); another guest's conversation: 42501.
- Blank, whitespace-only and 4001-character content: refused before Postgres; the box has
  `maxLength`.
- Non-UUID ids from a tampered request: refused without a database call.
- Realtime echo of the own message arriving before the action returns, and after: one entry.
- Two tabs: tab B receives the insert through Realtime; tab A dedupes its own echo.
- Chat off with a conversation: history and note, no box; chat off without one: nothing; member:
  "This is your property", no guest reads.
- Logged-out caller of the action: `refused`; anon RPC: 42501.
- Deleted unit: page 404 (no unit row); insert refused by #24 rules.

## Acceptance Criteria

- `send_guest_message` exists, is security invoker with `search_path = ''`, executable by
  `authenticated` only, and returns the same row for the same (`conversation_id`,
  `client_message_id`); `tenant_id` comes from the conversation.
- `public.message` is in `supabase_realtime`; `public.message_turn` is not.
- pgTAP: duplicates give one row; another guest can neither insert into nor read the
  conversation; new inserts are refused with chat off, free plan or membership.
- Integration: `sendGuestMessage` twice with one id gives one message and the same id; two ids
  give two; a Realtime subscriber logged in as another guest receives nothing while the owner's
  subscriber receives the insert.
- `/stay/[unitId]` shows an enabled message box for a guest with a conversation and chat
  available; a sent message shows "Sending..." then normal; a failed one "Not sent." with Retry,
  which reuses the `client_message_id`.
- With chat off and an existing conversation the page shows past messages, "Chat is not
  available for this unit right now." and no message box; a member still sees "This is your
  property".
- No Inngest event, agent call or usage row is added; no service role key under `apps/web/src`.
- All existing tests pass, the build passes, no em-dashes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn supabase start` - local database for pgTAP and the integration tests (idempotent).
- `yarn supabase db reset` - applies the new migration and the demo seed locally.
- `yarn supabase test db` - all pgTAP files, including `send_guest_message.test.sql`.
- `yarn turbo run typecheck --filter=./apps/web` - types of the new modules, component and tests.
- `yarn turbo run lint --filter=./apps/web` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and the plan.
- `yarn knip` - no unused exports or files from the new modules.
- `yarn turbo run test --filter=./apps/web` - unit tests and the integration tests (run after the
  reset so the new migration is applied; the integration tests run because Supabase is up).
- `yarn turbo run build --filter=./apps/web` - the Next build with the client component.
- `yarn turbo run build` - unfiltered build, since `supabase/` also changed.

## Notes

- No new dependency: `@supabase/ssr` (`createBrowserClient`) and `@supabase/supabase-js`
  (Realtime) are already in `apps/web`. Node 24 provides the global `WebSocket` the integration
  test's Realtime client needs.
- Realtime `postgres_changes` checks the subscriber's SELECT policies per row; the guest
  policy uses `private.current_guest_ids()` (from `auth.uid()`), which works under Realtime's
  claims. `setAuth` with the user's access token must run before `subscribe`, otherwise the
  channel runs as anon and receives nothing (the integration control subscriber catches that).
- Same `client_message_id` with different content returns the first stored content; the browser
  never reuses an id for a new message, so this only happens for a forged request.
- M1.3 adds the Inngest event after a fresh insert; the function's pre-select tells the caller
  nothing about fresh versus replayed today. If M1.3 needs it, add a column to the return in a new
  migration rather than editing this one.
- Commits: this change spans `supabase/` and `apps/web`, so Conventional Commits without a scope.
