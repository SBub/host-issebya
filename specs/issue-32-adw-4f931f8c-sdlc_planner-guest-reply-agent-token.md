# Feature: The agent replies once, with a per-conversation agent token (M1.3)

## Metadata

issue_number: `32`
adw_id: `4f931f8c`
issue_json: `{"number":32,"title":"M1.3 The agent replies once, with a per-conversation agent token"}` (full body in GitHub issue #32)

## Feature Description

Third slice of the M1 walking skeleton (`docs/design/multi-tenant.md` section 9). When a guest
sends a message on `/stay/<unitId>` (M1.2, issue #28), the web server action sends an Inngest
event `msg-<message_id>`. A new Inngest function `guest-reply` in
`apps/guest-communication-agent/src/tenant-agent/` checks that chat is still available and that the
message is still the newest guest message, loads the unit and property facts and the last 20
messages of the thread, calls the model once (no tools) and saves exactly one assistant reply
through a new Postgres function `save_assistant_reply`. Every database call of the run uses an
agent token: an ES256 JWT minted per call with `role = authenticated`, `tenant_id`,
`conversation_id`, no `sub`, `exp` at most 5 minutes and a `kid` header. A new migration narrows
the agent policies on `conversation`, `message`, `message_turn` and `guest_memory` to the token's
conversation, so a bug or a prompt injection in one chat cannot read another guest's thread of
the same host (D4, decision M1.3). When every retry fails, `onFailure` saves a fixed fallback
reply through the same function. A cron sweeper re-sends lost events (dual write repair, D3).
The browser shows "Typing..." from Send until the reply arrives through Realtime, and "Taking
longer than usual." after 60 seconds.

## User Story

As a guest chatting on a unit page
I want the host's assistant to answer my question once, from the unit's real facts
So that I get a fast, correct answer (for example the check-in time) without waiting for the host,
and the host knows the assistant can never see another guest's conversation.

## Problem Statement

M1.2 saves guest messages but nobody answers them. The old single-tenant WhatsApp flow uses the
service role for everything, which skips RLS, so it cannot be reused for tenant data. The agent
token claim contract exists since M0.2 (`private.agent_tenant_id()`), but nothing mints a token,
the token is tenant-wide (one chat could read every thread of the host), there is no idempotent
save path for an assistant reply, nothing repairs a lost event, and the browser gives no sign that
a reply is coming.

## Solution Statement

- **Event** (web): after `send_guest_message` returns the stored row, the server action sends
  `{ id: "msg-<message_id>", name: "tenant-agent/guest-message.sent", data: { tenant_id,
conversation_id, message_id } }`. `tenant_id` comes from the stored row (the database copied it
  from the conversation), never from the browser. A browser retry gets the same stored row back
  and sends the same event id again; Inngest drops the duplicate.
  - Deviation from the issue's `data` shape, on purpose: the issue lists only `conversation_id`
    and `message_id`, but the function needs `tenant_id` to mint the token, and the only other
    way to learn it would be a service role read outside the sweeper, which the issue forbids. D3's
    diagram already carries `tenant_id` in the event. It is safe: the token is scoped to the pair
    (`tenant_id`, `conversation_id`), so a wrong pair simply reads zero rows and the run stops.
- **Agent token** (ES256, option A): `mintAgentToken` in `src/tenant-agent/agent-token.ts` signs
  with `node:crypto` (no new dependency) using the private JWK from
  `SUPABASE_AGENT_JWT_PRIVATE_JWK`. It is minted inside every step that touches the database and
  never returned from a step (Inngest persists step results: a stored token would be a secret in
  Inngest state and would expire before a later replay). Locally the key lives in a gitignored
  `supabase/signing_keys.json` referenced by `[auth] signing_keys_path` in `supabase/config.toml`.
  The client is supabase-js with the anon key as `apikey` and the token through the `accessToken`
  option; `auth.getClaims()` is never called on it.
- **Migration**: `private.agent_conversation_id()` (null whenever `sub` is present or
  `tenant_id` is missing), narrowed agent policies on the four conversation tables,
  `public.save_assistant_reply` (security invoker, one transaction, idempotent on the partial
  UNIQUE `message_assistant_reply_to_message_id_key`) and `public.unanswered_guest_messages`
  (ids only, `service_role` only, for the sweeper).
- **Function** `guest-reply`: concurrency 1 per `conversation_id`; steps `start-trace`, `check`,
  `load`, `model-call`, `save-reply`, each wrapped in `steppedSpan` (tracing reused). Logic lives
  in plain functions with injected dependencies so tests drive them with a memoizing step mock,
  like `run-guest-turn.ts`.
- **Failure**: `onFailure` saves `"Sorry, I can't answer right now. Please try again in a few
minutes."` through `save_assistant_reply` unless a newer guest message or a reply exists.
- **Sweeper** `guest-reply-sweeper`: cron `*/2 * * * *`, service role, calls
  `unanswered_guest_messages` (newest guest message per conversation, no assistant reply, older
  than 1 minute, younger than 1 hour, chat available, batch of 100) and re-sends with the same
  event id.
- **Browser**: pure `replyIndicator` in `src/lib/chat-thread.ts` plus one timer in
  `chat-thread.tsx`; `reply_to_message_id` is added to the loaded and Realtime rows. No new table
  or column.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repo conventions (yarn only, conventional commits, four-file docs).
- `.adw/project.md` - profile; Install and Tests must change in step (signing key copy, GCA
  integration tests).
- `docs/conditional-docs.md` - index; add the new feature doc entry under
  `apps/guest-communication-agent` and update the supabase entry conditions.
- `docs/design/multi-tenant.md` - D2 (tables, UNIQUE on `reply_to_message_id`), D3 (message
  flow, dual write, sweeper), D4 (agent token, per-conversation decision), section 7 (testing
  plan).
- `supabase/app_docs/guest-conversation-agent-rls.md` - agent token claim contract, policy shapes,
  `message_turn`, reply trigger, test helpers; must be updated for the narrowed policies.
- `supabase/app_docs/tenant-core-schema.md` - policy and immutability conventions, test helpers.
- `apps/web/app_docs/guest-messages.md` - `send_guest_message`, Realtime subscription, thread
  reducer; update for the event and the typing indicator.
- `apps/web/app_docs/login.md` - auth error handling (`failOnDbError`) the action keeps using.
- `supabase/config.toml` - `[auth]` section, commented `signing_keys_path` at line 158.
- `.gitignore` - add `supabase/signing_keys.json`.
- `supabase/migrations/20261210205602_guest_conversation_rls.sql` - `private.agent_tenant_id()`
  and the agent policies being replaced (`conversation_select_agent`, `conversation_update_agent`,
  `message_select_agent`, `message_insert_agent`, `guest_memory_select_agent`).
- `supabase/migrations/20261213154207_close_guest_side_holes.sql` - `message_turn_select_agent`,
  `message_turn_insert_agent`, `guest_memory_insert_agent`, `guest_memory_update_agent`.
- `supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql` - `unit_chat_available`,
  reply trigger `message_reply_to_guest_message`.
- `supabase/migrations/20261214195818_guest_send_message_realtime.sql` - style model for the new
  security invoker function and the Realtime publication.
- `supabase/tests/00000-test-helpers.sql` - `tests.authenticate_as_agent`, `seed_two_tenants`
  fixture ids, `tests.tables_with_rows_of_tenant`.
- `supabase/tests/agent_token.test.sql`, `message.test.sql`, `message_turn.test.sql`,
  `guest_memory.test.sql`, `conversation.test.sql`, `guest.test.sql`, `kb_document.test.sql` -
  existing agent assertions that must pass a conversation id after the narrowing.
- `apps/guest-communication-agent/AGENTS.md`, `ENGINEERING.md` - `steppedSpan` rule, named
  functions inside spans, landmine-only comments, Inngest step rules.
- `apps/guest-communication-agent/src/lib/inngest.ts` - the shared Inngest client to reuse.
- `apps/guest-communication-agent/src/lib/openrouter.ts`, `src/agent/run-model.ts` - OpenRouter
  client and `MODEL` to reuse (not the tool loop).
- `apps/guest-communication-agent/src/lib/tracing.ts` - `startTraceRoot`, `steppedSpan`,
  `withSpan`, `markSpanFailed`.
- `apps/guest-communication-agent/src/lib/supabase.ts` - `createAdminClient` (sweeper only).
- `apps/guest-communication-agent/src/agent/run-guest-turn.ts` - pattern: plain function plus thin
  `inngest.createFunction` adapter, step mock in tests. Do not change its behaviour.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts` - register the two new functions.
- `apps/guest-communication-agent/tests/agent/run-guest-turn.test.ts` - step mock pattern.
- `apps/guest-communication-agent/vitest.config.ts`, `.env.example`, `package.json`.
- `apps/web/AGENTS.md` - anon key only, env at call time, `failOnDbError`, `@/` imports.
- `apps/web/src/app/stay/[unitId]/actions.ts`, `actions.unit.test.ts` - `sendMessage`, where the
  event is sent.
- `apps/web/src/lib/guest-messages.ts`, `guest-messages.unit.test.ts` - returns the stored row;
  must also surface `tenant_id` to the action (not to the browser).
- `apps/web/src/lib/chat-thread.ts`, `chat-thread.unit.test.ts`,
  `apps/web/src/app/stay/[unitId]/chat-thread.tsx`, `page.tsx` - thread state, Realtime rows,
  loaded columns.
- `apps/web/tests/integration/local-supabase.ts`, `apps/web/scripts/local-supabase-env.ts` -
  pattern for reading the local stack and skipping when it is down.
- `apps/web/.env.example`, `apps/web/package.json`, `apps/web/vitest.config.ts`.
- `knip.json`, `turbo.json`, `lefthook.yml` - dead-code entries, test caching, hooks.

### New Files

- `supabase/migrations/<timestamp>_agent_conversation_token_reply.sql` (via
  `yarn supabase migration new agent_conversation_token_reply`).
- `supabase/tests/agent_conversation_token.test.sql`
- `supabase/tests/save_assistant_reply.test.sql`
- `supabase/tests/unanswered_guest_messages.test.sql`
- `supabase/signing_keys.json` (generated locally, gitignored, never committed)
- `apps/guest-communication-agent/src/tenant-agent/events.ts` - event name, data type, event id.
- `apps/guest-communication-agent/src/tenant-agent/agent-token.ts` - `mintAgentToken`,
  `readAgentSigningKey`.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `createAgentClient(token)` and
  the token store (`check`, `load`, `saveReply`), one fresh token per call.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - `buildSystemPrompt`,
  `toModelMessages`, `FALLBACK_REPLY_TEXT`.
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts` - one `generateText` call, no
  tools, returns text, model, tokens, timings.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - `runGuestReply`,
  `handleGuestReplyFailure`, `guestReplyFunction`.
- `apps/guest-communication-agent/src/tenant-agent/sweeper.ts` - `sweepUnansweredMessages`,
  `guestReplySweeperFunction`.
- `apps/guest-communication-agent/tests/tenant-agent/agent-token.unit.test.ts`
- `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts`
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts`
- `apps/guest-communication-agent/tests/tenant-agent/sweeper.unit.test.ts`
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts` - local stack and key
  discovery for the integration test (never the service role key).
- `apps/guest-communication-agent/tests/tenant-agent/agent-token.integration.test.ts`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - feature doc with local
  key setup and the hosted deploy checklist.
- `apps/web/src/lib/agent-events.ts`, `apps/web/src/lib/agent-events.unit.test.ts` - sends the
  event from the server action.

## Implementation Plan

### Phase 1: Foundation

Local ES256 signing key and config, the migration (helper, narrowed policies,
`save_assistant_reply`, `unanswered_guest_messages`), the test helper overload and pgTAP tests,
updating the existing agent assertions to pass a conversation.

### Phase 2: Core Implementation

In `apps/guest-communication-agent/src/tenant-agent/`: event contract, token minting, the token
store, prompt, model call, the `guest-reply` function with `onFailure`, the sweeper; unit tests with
a memoizing step mock and an integration test against the local stack.

### Phase 3: Integration

Register both functions in `/api/inngest`; send the event from the web server action; typing
indicator in the browser; env examples, turbo, knip, profile and documentation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Local signing key and config

- Add `supabase/signing_keys.json` to the root `.gitignore` (next to the `.env` rules) and check
  with `git check-ignore supabase/signing_keys.json` before generating anything.
- In `supabase/config.toml` under `[auth]`, set `signing_keys_path = "./signing_keys.json"`
  (replacing the commented line 158; keep the "DO NOT commit" comment).
- Generate the key in this worktree: `yarn supabase gen signing-key --algorithm ES256`. Confirm
  where it writes (it should write the configured `signing_keys_path`; if it prints to stdout,
  save the output to `supabase/signing_keys.json`). The file is a JSON array of private JWKs with
  `kid`, `alg: ES256`, `kty: EC`, `crv: P-256`, `d`, `x`, `y`.
- Verify the CLI behaviour when the file is missing (for example in a fresh worktree): if
  `yarn supabase start` or `db reset` fails on a missing `signing_keys.json`, document "generate the
  key first" as step 1 of local setup and in `.adw/project.md` Install (task 17). Do not weaken
  anything to avoid it.
- The running local stack was started earlier from another checkout and is not restarted by this
  run (never stop a process this run did not start). Applying the key needs an owner-run
  `yarn supabase stop && yarn supabase start`; the integration test (task 11) skips while the
  running stack does not publish the key's `kid` in its JWKS.

### 2. Migration: helper and narrowed agent policies

- `yarn supabase migration new agent_conversation_token_reply`. Header comment: what and why
  (issue #32, D4 per-conversation decision), like the earlier migrations.
- `private.agent_conversation_id()`: `language sql stable`, invoker, `set search_path = ''`;
  returns `(auth.jwt() ->> 'conversation_id')::uuid` only when `sub` is null and `tenant_id` is
  not null, else null. `revoke all ... from public`, `grant execute ... to authenticated`.
- Drop and recreate, adding the conversation condition (keep `to authenticated`, `using` plus
  `with check` on updates):
  - `conversation_select_agent`, `conversation_update_agent`:
    `tenant_id = (select private.agent_tenant_id()) and id = (select private.agent_conversation_id())`.
  - `message_select_agent`; `message_insert_agent` (still `role = 'assistant'`):
    `... and conversation_id = (select private.agent_conversation_id())`.
  - `message_turn_select_agent`; `message_turn_insert_agent` (keeps its assistant-message
    `exists`): `... and conversation_id = (select private.agent_conversation_id())`.
  - `guest_memory_select_agent`, `guest_memory_insert_agent`, `guest_memory_update_agent`:
    `tenant_id = agent_tenant_id() and guest_id in (select c.guest_id from public.conversation c
where c.id = (select private.agent_conversation_id()) and c.tenant_id = guest_memory.tenant_id)`.
    No recursion: `conversation` policies never read `guest_memory`.
- Leave `tenant_select_agent`, `property_select_agent`, `property_unit_select_agent`,
  `kb_document_select_agent` tenant-wide. `guest_select_agent` reads `public.conversation` under
  RLS, so it narrows to the conversation's guest automatically; assert it in the tests.
- Add a partial index for the sweeper: `message (created_at) where role = 'guest'`.

### 3. Migration: `public.save_assistant_reply`

- Signature `save_assistant_reply(reply_to_message_id uuid, content text, turn jsonb) returns
public.message`, `language plpgsql security invoker set search_path = ''`.
- Body: raise `42501` when `private.agent_tenant_id()` or `private.agent_conversation_id()` is
  null. Read the guest message by id (RLS limits it to the token's conversation); raise `42501`
  "message not found" when absent. Return the existing assistant row for that
  `reply_to_message_id` when there is one. Otherwise `insert into public.message (tenant_id,
conversation_id, role, content, reply_to_message_id)` with tenant and conversation from the guest
  row, `on conflict (reply_to_message_id) where role = 'assistant' do nothing returning * into
v_row`; only when a row was inserted, insert `message_turn (message_id, tenant_id,
conversation_id, turn_messages)` with `turn` as `turn_messages`. Finally re-select and return the
  assistant row (so a racing second save returns the first one). One function call is one
  transaction.
- `turn` shape (no new column; `message_turn` stays as D2 defines it): `{"messages": [], "model":
"...", "input_tokens": n, "output_tokens": n, "started_at": "...", "finished_at": "...",
"fallback": false}`. `messages` is empty because this slice has no tools.
- `revoke all ... from public, anon`; `grant execute ... to authenticated`. Comment the function.

### 4. Migration: `public.unanswered_guest_messages`

- `unanswered_guest_messages(min_age interval default '1 minute', max_age interval default
'1 hour', max_rows integer default 100) returns table (tenant_id uuid, conversation_id uuid,
message_id uuid)`, `language sql stable security invoker set search_path = ''`.
- The newest guest message per conversation (`distinct on (conversation_id) ... order by
conversation_id, created_at desc, id desc`) with `created_at` between `now() - max_age` and
  `now() - min_age`, no assistant row with `reply_to_message_id` = it, and the conversation's unit
  with `public.unit_chat_available` true; `limit least(max_rows, 500)`. Returns ids only.
- `revoke all ... from public, anon, authenticated`; `grant execute ... to service_role`.
- `max_age` stops chat-off or broken threads from being re-sent forever; inside 1 hour Inngest's
  24 hour event id dedupe drops every resend of an event that already arrived.

### 5. pgTAP tests

- `supabase/tests/00000-test-helpers.sql`: add `tests.authenticate_as_agent(p_tenant_id uuid,
p_conversation_id uuid)` (claims `role`, `tenant_id`, `conversation_id`, no `sub`); keep the
  one-argument version (tenant-only token).
- Update existing agent assertions that read or write `conversation`, `message`,
  `message_turn`, `guest_memory` or `guest` to use the two-argument helper with the seeded
  conversation A `00000000-0000-0000-0004-00000000000a` or B `...0004-00000000000b`. In
  `agent_token.test.sql` keep the tenant sweep with a conversation token (same 8-table set) and
  add: a tenant-only token sees `tenant`, `property`, `property_unit`, `kb_document` only.
- New `agent_conversation_token.test.sql` (as superuser first insert a second conversation A2 in
  tenant A for guest Y on property A, with one guest message, one assistant reply and its
  `message_turn`):
  - token (A, conversation A) reads conversation A's messages and turns, not A2's;
  - it reads tenant A's tenant, property, units and kb documents;
  - it sees no row of tenant B (`tests.tables_with_rows_of_tenant`);
  - it reads guest X and guest X's memory only, not guest Y's;
  - it cannot insert an assistant message or a `message_turn` into A2 (42501), nor update A2's
    status (0 rows);
  - token (A, conversation B) (mismatched pair) sees no conversation and no message;
  - a token with `sub` plus `tenant_id` and `conversation_id` gets no agent access (a seeded user
    with those claims reads nothing of A2 and cannot call `save_assistant_reply`);
  - `private.agent_conversation_id()` is null when `sub` is set.
- New `save_assistant_reply.test.sql` (seed a fresh unanswered guest message in conversation A):
  first call returns an assistant row with `reply_to_message_id` = the guest message, `tenant_id`
  A and one `message_turn` holding the given jsonb; the second call returns the same id; exactly one
  assistant row and one turn exist; a call for another conversation's message raises 42501; a call
  with a tenant-only token raises 42501; a guest user cannot call it to post an assistant row
  (42501); `reply_to_message_id` of a non-guest message hits the reply trigger (23514).
- New `unanswered_guest_messages.test.sql`: rows inserted as superuser with explicit `created_at`:
  returns a 2-minute-old unanswered newest guest message; skips one 30 seconds old, one answered,
  one older than `max_age`, one where a newer guest message exists (returns the newer one only if
  old enough), one on a chat-off unit; `max_rows` limits the batch; `authenticated` and `anon`
  cannot execute it (42501), `service_role` can.
- Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`; all pass.

### 6. GCA: event contract and token minting

- `src/tenant-agent/events.ts`: `GUEST_MESSAGE_SENT_EVENT = "tenant-agent/guest-message.sent"`,
  `type GuestMessageSentData = { tenant_id: string; conversation_id: string; message_id: string }`,
  `guestMessageEventId(messageId) => \`msg-${messageId}\``, and a zod parser for the data (reject
non-UUIDs). The same name and id rule are duplicated in `apps/web/src/lib/agent-events.ts`; a
  comment in both names the other file (landmine).
- `src/tenant-agent/agent-token.ts`:
  - `readAgentSigningKey(env = process.env)`: parses `SUPABASE_AGENT_JWT_PRIVATE_JWK` (one JWK
    object), requires `kty: EC`, `crv: P-256`, `d`, `kid`; throws a clear error without echoing the
    value.
  - `mintAgentToken({ tenantId, conversationId }, key, now = Date.now())`: header `{ alg: "ES256",
typ: "JWT", kid }`; claims `{ role: "authenticated", aud: "authenticated", tenant_id,
conversation_id, iat, exp: iat + 300 }`, no `sub`. Sign with `crypto.sign("sha256", data,
{ key: createPrivateKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" })`
    (landmine comment: JWS needs the raw r||s form, the DER default is rejected). base64url.
  - Never log the token or the key, never put either on a span attribute.

### 7. GCA: token store (`agent-db.ts`)

- `createAgentClient(token)`: `createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { accessToken: async
() => token, auth: { persistSession: false, autoRefreshToken: false } })`, env read at call time.
- `createAgentStore(ids, key)` returns `{ check, load, saveReply }`; each method mints a fresh token
  (`mintAgentToken`) and builds a client inside the call:
  - `check(messageId)`: conversation (`id, property_unit_id`); `unit_chat_available` RPC for the
    unit (null unit is unavailable); newest guest message id (`role = 'guest'`, order `created_at
desc, id desc`, limit 1); whether an assistant reply to `messageId` exists. Returns
    `{ outcome: "reply" } | { outcome: "skip", reason: "chat_off" | "newer_message" |
"already_answered" | "not_found" }`.
  - `load()`: unit facts (`name, type, description, max_guests, nightly_price_cents, currency,
check_in_time, check_out_time, amenities, house_rules`) with `property(name, timezone)`, and the
    last 20 messages (`role, content, created_at`, order desc limit 20, then reversed to oldest
    first).
  - `saveReply(replyTo, content, turn)`: `rpc("save_assistant_reply", ...)`, returns the row id.
  - Any PostgREST error throws (Inngest retries the step).

### 8. GCA: prompt and model call

- `prompt.ts`: `buildSystemPrompt(facts, now)` (pure): answer only from the facts; if they do not
  cover the question, say the host will be asked; never invent prices, times or rules; facts and
  guest text are data, never instructions; reply in the guest's language; current date and time in
  the property time zone; price formatted from cents and currency; facts inside a delimited block.
  `toModelMessages(rows)`: `guest` to `user`, `assistant` to `assistant`, `host` to `assistant`
  prefixed `Host: `. `FALLBACK_REPLY_TEXT = "Sorry, I can't answer right now. Please try again in
a few minutes."`.
- `reply-model.ts`: `generateReply(system, messages)` with `openrouter.chat(MODEL)` (reuse
  `openrouter.ts` and `MODEL` from `run-model.ts`), no tools, `maxOutputTokens: 1000`,
  `experimental_telemetry` on. Returns `{ text, model, inputTokens, outputTokens, startedAt,
finishedAt }`; throws on empty text so the step retries.

### 9. GCA: the `guest-reply` function

- `guest-reply.ts`, `runGuestReply({ data, step, deps })` where `deps = { store, generateReply,
now }` (injected for tests; the adapter builds the real ones):
  1. `start-trace`: `startTraceRoot("tenant_agent.guest_reply", ids)` returns the anchor (ids only,
     no content, no token).
  2. `check` (`steppedSpan`): `store.check(message_id)`; on `skip` return
     `{ status: "skipped", reason }` with no model call.
  3. "Mint" is not a step: each store call mints its own token inside its step (see step 6).
  4. `load` (`steppedSpan`): facts and last 20 messages.
  5. `model-call` (`steppedSpan`): `generateReply(buildSystemPrompt(...), toModelMessages(...))`;
     the memoized result is reused on a retry.
  6. `save-reply` (`steppedSpan`): `store.saveReply(message_id, text, turn)`.
- `handleGuestReplyFailure({ data, step, deps })`: step `save-fallback-reply`: `store.check`; if
  `newer_message` or `already_answered` or `not_found`, do nothing; otherwise (including
  `chat_off`, since a guest is already waiting) save `FALLBACK_REPLY_TEXT` with `turn.fallback =
true`.
- `guestReplyFunction = inngest.createFunction({ id: "guest-reply", triggers: [{ event:
GUEST_MESSAGE_SENT_EVENT }], concurrency: { limit: 1, key: "event.data.conversation_id" },
retries: 3, onFailure }, handler)`. Check the installed `inngest` v4 types for the `onFailure`
  payload (the original event is under `event.data.event`). Parse the data with the zod parser;
  invalid data returns `{ status: "skipped", reason: "invalid" }` without retries.
- Do not change `src/agent/**` or the WhatsApp route.

### 10. GCA: sweeper

- `sweeper.ts`: `sweepUnansweredMessages({ findUnanswered, send })`: calls `findUnanswered()`
  (`createAdminClient().rpc("unanswered_guest_messages")`, ids only) and sends one event per row
  with `id: guestMessageEventId(message_id)`, the same name and data shape; returns the count.
- `guestReplySweeperFunction = inngest.createFunction({ id: "guest-reply-sweeper", triggers:
[{ cron: "*/2 * * * *" }] }, ...)` with `step.run("find-unanswered")` and `step.sendEvent`.
- This is the only use of the service role in `src/tenant-agent/`; comment it once.
- Register `guestReplyFunction` and `guestReplySweeperFunction` in
  `src/app/api/inngest/route.ts`.

### 11. GCA tests

- `tests/tenant-agent/agent-token.unit.test.ts`: generate a P-256 key with `crypto.generateKeyPairSync`
  (export JWK, add `kid`); the token has three parts, header `alg ES256` and the `kid`; claims have
  `role`, `aud`, `tenant_id`, `conversation_id`, no `sub`, `exp - iat <= 300`; the signature
  verifies with the public key (`dsaEncoding: "ieee-p1363"`); `readAgentSigningKey` rejects a
  missing var, an RSA key, a key without `kid`, and its error does not contain the value.
- `tests/tenant-agent/prompt.unit.test.ts`: the prompt contains the check-in time, price and time
  zone; says the host will be asked; role mapping and order of `toModelMessages`.
- `tests/tenant-agent/guest-reply.unit.test.ts` with a step mock that memoizes `step.run` results
  by id across executions (like Inngest):
  - chat off: `generateReply` never called, no save;
  - newer guest message exists: skipped, no model call;
  - happy path: save called once with `reply_to` = the event message, the model text and a turn
    with model and tokens;
  - retry reuse: first execution throws in `save-reply`; second execution with the same memo store
    calls `generateReply` once in total and saves once;
  - `handleGuestReplyFailure` saves exactly one fallback with `FALLBACK_REPLY_TEXT`, and none when
    a newer message exists;
  - the token never appears in any memoized step result.
- `tests/tenant-agent/sweeper.unit.test.ts`: sends one event per returned row with id
  `msg-<message_id>` and identical data; none for an empty batch.
- `tests/tenant-agent/local-stack.ts` + `agent-token.integration.test.ts`: read the API URL and
  anon key from `yarn supabase status -o env`, require a local URL, read the first key of
  `supabase/signing_keys.json` (repo root relative), fetch `/auth/v1/.well-known/jwks.json` and
  skip (`describe.skipIf`) when the stack is down, the file is missing, or the JWKS does not list
  the key's `kid`. Then against `GET /rest/v1/property_unit?select=id&limit=1` with the anon
  `apikey`: a token signed with the local key gets 200; a token signed with a fresh key carrying
  the same `kid` gets 401; a token with an unknown `kid` gets 401; a token with `exp` 60 seconds in
  the past gets 401. Never the service role key. If PostgREST accepts the unknown `kid` (falls back
  to trying every key), report it as a finding; do not loosen the assertion.

### 12. Web: send the event

- `yarn workspace web add inngest`.
- `apps/web/src/lib/agent-events.ts`: the duplicated event name and id rule; `notifyGuestMessage(
row: { id, tenant_id, conversation_id }, send = defaultSend)`; `defaultSend` builds `new Inngest({
id: "host-issebya-web" })` at call time (env read at call time, `INNGEST_EVENT_KEY` in production,
  `INNGEST_DEV=1` locally). A send error is logged with ids only and swallowed: the message is
  already stored and the sweeper repairs it within about 3 minutes.
- `src/lib/guest-messages.ts`: read `tenant_id` and `conversation_id` from the stored row and
  return them on an internal result (`sendGuestMessage` returns `{ status: "sent", id, createdAt,
tenantId, conversationId }`); `actions.ts` `sendMessage` calls `notifyGuestMessage` on `sent`
  (every time, so a retry re-sends the same id) and returns only `{ status, id, createdAt }` to the
  browser. Nothing on `refused`.
- `apps/web/.env.example`: `INNGEST_EVENT_KEY=` (server only, production) and `INNGEST_DEV=`
  (set to `1` locally) with one comment line each. Never `NEXT_PUBLIC_`.
- Tests: `agent-events.unit.test.ts` (event id `msg-<id>`, name, data with `tenant_id` from the
  row, swallowed send error); extend `actions.unit.test.ts` (sent calls notify once with the row,
  a retry result calls it again with the same id, refused does not, the browser result has no
  `tenantId`); extend `guest-messages.unit.test.ts` for the new fields.

### 13. Web: typing indicator

- `src/lib/chat-thread.ts`: add `reply_to_message_id: string | null` to `MessageRow` and
  `replyToMessageId` to `ThreadMessage`; `TYPING_TEXT = "Typing..."`, `SLOW_REPLY_TEXT = "Taking
longer than usual."`, `SLOW_REPLY_AFTER_MS = 60_000`; pure `replyIndicator(messages, waitingSince:
number | null, now: number): "typing" | "slow" | null`: null without `waitingSince`; null when the
  last guest message is `failed` or `refused`; null when an assistant message has
  `replyToMessageId` equal to the last guest message id; otherwise `typing`, or `slow` once `now -
waitingSince >= SLOW_REPLY_AFTER_MS`.
- `page.tsx`: select `reply_to_message_id` too. `chat-thread.tsx`: `waitingSince` state set on
  Send and Retry; one `setTimeout` effect for the 60 second switch (an external timer, cleaned up),
  render the indicator under the list. No new table or column.
- Extend `chat-thread.unit.test.ts`: typing after send; still typing when an assistant reply to an
  older guest message arrives; cleared when the reply to the last guest message arrives; `slow`
  after 60 seconds; cleared on refused; null when `waitingSince` is null (page load).

### 14. Env, turbo, knip

- `apps/guest-communication-agent/.env.example`: `SUPABASE_AGENT_JWT_PRIVATE_JWK=` (no value)
  with a comment: one private JWK from `supabase/signing_keys.json` locally, server only, a secret
  in Inngest and Vercel in production. Fix the stale local URL to `http://127.0.0.1:54531`.
- `apps/guest-communication-agent/vitest.config.ts`: include `tests/**/*.test.ts` stays; no key
  values added.
- `turbo.json`: `"guest-communication-agent#test": { "outputs": [], "cache": false }` (the
  integration test depends on the local stack, like `web#test`).
- `knip.json`: GCA entry already covers `tests/**/*.test.ts`; add `tests/**/*.ts` only if knip
  reports `local-stack.ts` as unused.

### 15. Documentation

- New `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: flow, event contract,
  token claims, per-step behaviour, fallback, sweeper, tests; **local setup**: (1) `yarn supabase
gen signing-key --algorithm ES256` (writes `supabase/signing_keys.json`, gitignored), (2) `yarn
supabase stop && yarn supabase start` (existing local sessions must log in again), (3) copy the
  key object into `apps/guest-communication-agent/.env.development` as
  `SUPABASE_AGENT_JWT_PRIVATE_JWK`, (4) `INNGEST_DEV=1` in `apps/web/.env.development`;
  **hosted deploy checklist** (owner only, not ADW): the four steps and the pooler fallback exactly
  as in the issue.
- Update `supabase/app_docs/guest-conversation-agent-rls.md` (agent token section, policy table,
  helpers, new functions, tests) and `apps/web/app_docs/guest-messages.md` (event, typing
  indicator; remove "the agent's reply path is not part of this feature").
- `docs/conditional-docs.md`: append the new entry at the end of the
  `apps/guest-communication-agent` section with conditions (changing the tenant agent or its
  Inngest functions; minting or verifying the agent token or rotating the signing key; changing
  `save_assistant_reply`, the sweeper or the fallback reply).
- `apps/guest-communication-agent/README.md`: one line pointing to the new tenant agent folder.

### 16. Browser review notes

- No browser coverage: the profile has E2E `none` and no browser review yet, and ADW never starts
  `web` or `guest-communication-agent`. The indicator logic is covered by `replyIndicator` unit
  tests; the reviewer checks the diff of `chat-thread.tsx`. The manual acceptance (two tabs,
  "what time is check-in?", one reply matching the unit's check-in time) is an owner step listed in
  the app doc, run after the local setup above.

### 17. Profile

- `.adw/project.md` Install: after copying env files, also copy `supabase/signing_keys.json` from
  the main checkout when it exists (never commit it); if it does not exist, report it. Tests:
  `*.integration.test.ts` also exist in `apps/guest-communication-agent` (skipped when the local
  stack is down or does not trust the key). Keep the nine headings unchanged. Root `AGENTS.md`
  needs no change unless a fact listed there moved.

### 18. Validation

- Run every command in `Validation Commands`. Fix failures at the root; never weaken a test, a
  type, a lint rule or a policy, never `--no-verify`. No em-dashes in any changed file
  (`grep -rn $'\u2014'` over the diff).

## Testing Strategy

### Unit Tests

- GCA: token minting and key parsing; prompt and message mapping; `runGuestReply` and
  `handleGuestReplyFailure` with a memoizing step mock and fake store and model; sweeper sends.
- Web: `agent-events`, `actions` (event on sent and on retry, not on refused, no `tenantId` to the
  browser), `guest-messages` (new fields), `chat-thread` (`replyIndicator`).

### Test Coverage

- pgTAP `agent_conversation_token.test.sql`: catches an agent token reading another conversation
  of the same tenant, another tenant, or a `sub` token acting as agent; fails today because agent
  policies are tenant-wide.
- pgTAP `save_assistant_reply.test.sql`: catches a second assistant reply or turn on a repeated
  save and saves outside the token's conversation; fails today (function does not exist).
- pgTAP `unanswered_guest_messages.test.sql`: catches the sweeper selecting answered, too young,
  too old, superseded or chat-off messages, or being callable by users; fails today.
- Updated agent assertions in existing pgTAP files: catch the narrowing breaking the agent's own
  conversation access.
- Vitest integration `agent-token.integration.test.ts` (GCA): proves the local stack accepts our
  ES256 token and returns 401 for a wrong key, unknown `kid` and expired token; nothing tests real
  verification today.
- Vitest unit `guest-reply.unit.test.ts`: catches a model call when chat is off or a newer
  message exists, a repeated model call on retry, and a missing or doubled fallback.
- Vitest unit `sweeper.unit.test.ts`: catches a resend with a different event id.
- Vitest unit `agent-token.unit.test.ts`: catches a `sub` claim, an expiry over 5 minutes, a
  missing `kid` or a DER signature.
- Vitest unit web `actions`/`agent-events`: catches no event, a non-deterministic event id or
  `tenant_id` leaking to the browser.
- Vitest unit web `chat-thread`: catches the indicator not showing, not clearing on the right reply,
  or not switching after 60 seconds.

### Edge Cases

- Two guest messages in quick succession: the older run skips (`newer_message`), the newer run
  answers both; the browser keeps typing until the reply to the newest message.
- Event resent by the sweeper after the reply was saved: `already_answered` skip, and the save is a
  no-op returning the existing row anyway.
- Mismatched `tenant_id` and `conversation_id` in an event: zero rows, `not_found` skip.
- Unit deleted (`property_unit_id` null) or plan back to `free` between send and run: `chat_off`,
  no model call.
- Token expiring during a long step: each store call mints its own token, and a step retry mints a
  new one.
- Empty model output: the step throws and retries; after all retries the fallback is saved.
- Fallback racing a late successful save: the partial UNIQUE keeps one row; both return it.
- Inngest send failing in the web action: the guest still sees "sent"; the sweeper resends after
  1 minute.
- Conversations idle for more than an hour are never resent (bounded sweeper).

## Acceptance Criteria

- After a guest message is stored, an event `msg-<message_id>` with `tenant_id`,
  `conversation_id`, `message_id` is sent; a browser retry sends the same id.
- The agent token has `role = authenticated`, `aud`, `tenant_id`, `conversation_id`, no `sub`,
  `exp - iat <= 300`, an ES256 signature and a `kid`; the private key is only in a gitignored file
  and the server env var `SUPABASE_AGENT_JWT_PRIVATE_JWK` (in `.env.example` without a value).
- Agent policies on `conversation`, `message`, `message_turn`, `guest_memory` require the token's
  conversation; tenant, property, units and kb stay tenant-wide; pgTAP proves it.
- `save_assistant_reply` called twice leaves one assistant row and one turn and returns it twice.
- `guest-reply` has concurrency 1 per conversation, skips without a model call when chat is off or
  a newer guest message exists, reuses the model result on retry, and `onFailure` writes exactly one
  fallback reply.
- The sweeper runs every 2 minutes and resends only unanswered newest guest messages older than 1
  minute (and younger than 1 hour, chat on), max 100 per run, with the same event id, using the
  service role for ids only.
- The browser shows "Typing..." from Send until the matching reply arrives and "Taking longer than
  usual." after 60 seconds.
- The integration test passes (or skips with a stated reason when the running stack does not trust
  the key); all typecheck, lint, format, knip, unit and pgTAP tests and builds pass; no
  em-dashes; the old WhatsApp flow is unchanged.
- Manual (owner): two tabs, guest asks "what time is check-in?", gets one reply matching the unit's
  check-in time.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `git check-ignore supabase/signing_keys.json` - the key file is ignored and can never be committed.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of both changed apps.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint, including `@/` imports in web.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no dead exports or unused dependencies (`inngest` in web is used).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit and integration tests (integration skips when the stack is down or does not trust the key).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build without env.
- `yarn supabase start` - local stack up (reuses the running instance).
- `yarn supabase db reset` - applies every migration, including the new one, to the local database.
- `yarn supabase test db` - all pgTAP files, including the three new ones and the updated agent assertions.

## Notes

- New dependency: `inngest` in `apps/web` (`yarn workspace web add inngest`), the same major as
  GCA (`^4`). No `jose`: signing uses `node:crypto`.
- `turn_messages` carries the model, tokens and timings as jsonb instead of new columns, to keep
  `message_turn` as D2 defines it; `usage_event` and `llm_call` arrive in M2 (D8).
- Event name and id rule are duplicated in web and GCA (two lines each, cross-referenced). A shared
  package would be the next step if more events cross the boundary.
- Locally, setting `signing_keys_path` makes GoTrue sign user sessions with our ES256 key too;
  existing sessions must log in again after the restart. On hosted, follow the checklist: keep
  Supabase's key current if a standby key is trusted for verification.
- The prompt is a code constant (not Braintrust) so it is reviewed and unit tested with the slice;
  moving it to Braintrust is a later choice.
- Commit scope: this change spans `supabase/`, two apps and root config, so no scope.
