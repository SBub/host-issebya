# Bug: M2.1 follow-ups: tests own their data, answer edge cases, live inbox

## Metadata

issue_number: `58`
adw_id: `527cccb0`
issue_json: `{"number":58,"title":"M2.1 follow-ups: tests own their data, answer edge cases, live inbox"}`

## Bug Description

Six small gaps found in the review of #51 (M2.1, PR #55) and #53 (PR #54):

1. **Integration tests pollute the shared local database.**
   `apps/guest-communication-agent/tests/tenant-agent/escalate.integration.test.ts` signs up two
   guests, opens two conversations on the seeded Sea View unit and leaves an open
   "Is there a sauna nearby?" question in Demo Host's inbox on every run (the badge grows by one per
   pre-push). It also fails if a host turned chat off on Sea View.
   `kb-search.integration.test.ts` picks the lowest-id whole-property `kb_document` of each demo
   property (which can be a host-made FAQ or manual entry) and overwrites its `embedding` with a
   synthetic vector and `embedded_hash = content_hash`, so the row silently stops matching real
   searches and the sweeper never re-embeds it.
   Expected: after a test run, `unanswered_question`, `conversation`, `message`, `guest` and every
   `kb_document.embedding` / `embedded_hash` are exactly as before.
2. **Double submit shows "A teammate already answered" to the same host.** Two
   `answer_unanswered_question` calls with the same `client_message_id` at the same moment: the
   second waits on the row lock of the conditional `UPDATE`, re-reads `status = 'answered'`,
   updates zero rows and returns `already_answered`. Expected: it returns the first call's result
   (`status: 'answered'`, same `message_id`).
3. **The database does not check the answer or the FAQ title fallback.** An empty answer
   (`''`, `'   '`) or one over 4000 characters is accepted by the RPC (only the form checks it).
   With `save_to_kb = true` and no `faq_title`, the title falls back to the whole question (up to
   1000 characters), which violates `kb_document`'s 200-character title check, so the RPC fails
   with its own constraint (23514) and the answer is lost. Expected: 22023 for a bad answer; the
   fallback title is cut to 200 characters and the call succeeds.
4. **Members can close a question without answering.** `grant update (status)` plus
   `unanswered_question_update_member` let any member run
   `PATCH /unanswered_question?id=eq.<id> {"status":"answered"}` through PostgREST: the question
   leaves the inbox marked answered, but no host message exists and the guest never gets a reply.
   Expected: only a real answer (a host message replying to the guest message) can mark a question
   answered; dismiss keeps working.
5. **The guest sees "Sorry, try again" after an escalation was saved.** When the model calls
   `escalate_to_host` (the question is stored) and then every following model call fails,
   `handleGuestReplyFailure` saves `FALLBACK_REPLY_TEXT`
   ("Sorry, I can't answer right now. Please try again in a few minutes.") although the host was
   already asked. Expected: the fallback is the holding reply
   "The host has been asked and will reply here."
6. **The inbox list is not live.** `/dashboard/inbox` is a server component; only the badge
   subscribes to Realtime. New questions appear and answered or dismissed ones disappear only
   after a reload. Expected: every open inbox tab refetches the list on any insert or update of
   `unanswered_question`.

## Problem Statement

- Two agent integration tests mutate shared demo data they do not own and never restore it.
- `answer_unanswered_question` treats a lock-wait double submit as a lost race, trusts the caller
  for answer length and builds an FAQ title that can break its own constraint.
- The status column of `unanswered_question` can be set to `answered` without any answer.
- The failure handler of the guest reply does not know an escalation already happened.
- The inbox list has no Realtime subscription.

## Solution Statement

1. **Tests own their data** (`apps/guest-communication-agent` only). Add a test-only fixture helper
   that, through the existing test-only, local-only service role access
   (`tests/outbox/local-service-stack.ts`, the precedent from `outbox.integration.test.ts`),
   creates a fresh tenant on plan `pro` with one property and one chat-enabled unit (optionally a
   host user with a password and an owner membership), and deletes it all afterwards: deleting the
   tenant cascades properties, units, conversations, messages, unanswered questions, kb documents,
   outbox rows and memberships; deleting each created auth user cascades its `guest` row. The code
   under test still uses only the anon key and minted agent tokens or a user session.
   - `escalate.integration.test.ts`: guests chat on the fixture unit, never on Sea View; every
     auth user it creates is recorded and deleted in `afterAll`; `afterAll` then asserts that no
     row of the fixture tenant and no `guest` row of the created users remain.
   - `kb-search.integration.test.ts`: two fixture tenants, each with one whole-property
     `kb_document` inserted by the service role; the test embeds and searches only those rows,
     which are deleted with their tenant. No seeded row is read or written.
   - The other integration tests were checked (see Notes): `agent-token.integration.test.ts`
     writes nothing; `outbox.integration.test.ts` already deletes its rows; the `apps/web` tests
     never create an unanswered question nor write an embedding.
2. **Double submit** (new migration, `create or replace` of `answer_unanswered_question`): lock
   the question row first (`select ... for update`), then look up the host message by
   `(conversation_id, client_message_id)` again; if it exists (the first call committed while this
   one waited), return the first result as success. Only then check `status = 'open'`, insert the
   host message, close the question and save the FAQ.
3. **Answer and title checks** (same function): `btrim(answer)` must be 1 to 4000 characters, else
   `raise ... using errcode = '22023'`. The FAQ title fallback becomes
   `btrim(left(btrim(question), 200))`.
4. **No close without an answer** (same migration, `create or replace` of
   `private.unanswered_question_before_write`): for `current_user = 'authenticated'`, a change to
   `status = 'answered'` requires a host message in the same conversation with
   `reply_to_message_id = old.message_id`, else 23514. The answer function inserts the host message
   before its `UPDATE` (made safe by the row lock from 2), so it passes; a bare PostgREST update
   fails. Dismiss stays the direct update it is today: the trigger already allows only
   `open -> dismissed` and sets `answered_by = auth.uid()` and `answered_at = now()` itself, and
   `answered_by` / `answered_at` were never granted. This is the "policy that only allows open to
   dismissed with answered_by = auth.uid()" option of the issue, enforced in the trigger that
   already owns the status rules.
5. **Holding fallback** (`apps/guest-communication-agent`): `AgentStore.isEscalated(messageId)`
   reads `unanswered_question` by `message_id` as the conversation agent (the
   `unanswered_question_select_agent` policy already allows it). `handleGuestReplyFailure` saves
   `HOLDING_REPLY_TEXT` ("The host has been asked and will reply here.") when it returns true and
   `FALLBACK_REPLY_TEXT` otherwise. It must query the database: `onFailure` is a separate run, so
   the in-memory `escalated` flag of `runGuestReply` is gone.
6. **Live inbox list** (`apps/web`): extract the channel part of `subscribeToOpenQuestions` into
   `subscribeToQuestionChanges(supabase, topic, onChange)` (fires on every SUBSCRIBED and every
   change of `unanswered_question`); the badge keeps using it through `subscribeToOpenQuestions`
   with its own topic, and a new client component `InboxLiveRefresh` on `/dashboard/inbox`
   subscribes with a different topic and calls `router.refresh()`, so the server page refetches
   `inbox_questions`.

## Steps to Reproduce

Local stack only (`yarn supabase start`; this project's own Docker database, ports 5453x).

1. Inbox pollution: open `/dashboard/inbox` as `host@test.local`, note the count; run
   `yarn turbo run test --filter=./apps/guest-communication-agent`; reload: one more
   "Is there a sauna nearby?" question per run.
2. Embedding overwrite:
   `docker exec supabase_db_host-issebya psql -U postgres -c "select id, embedded_hash = content_hash, left(embedding::text, 30) from public.kb_document where property_unit_id is null order by property_id, id"`
   before and after the agent test run: the first row of each demo property now carries the
   synthetic `[1,0,0,0,0,0,0,1,...` vector.
3. FAQ title fallback (pgTAP or psql as a member): insert a question of 300 characters, call
   `answer_unanswered_question(<id>, 'Yes.', gen_random_uuid(), true)` without `faq_title`:
   `new row for relation "kb_document" violates check constraint ... title`.
4. Empty answer: `answer_unanswered_question(<id>, '   ', gen_random_uuid(), false)` succeeds and
   stores a blank host message (or fails on a message constraint rather than a clear 22023).
5. Close without answer: as a member,
   `update public.unanswered_question set status = 'answered' where id = <id>` succeeds and no
   host message exists.
6. Double submit: two concurrent calls with the same `client_message_id` (see the new integration
   test): the second returns `{"status":"already_answered"}`.
7. Fallback: in `guest-reply.unit.test.ts`, make the model return an `escalate_to_host` call and
   then reject; `handleGuestReplyFailure` saves `FALLBACK_REPLY_TEXT`.
8. Live list: open `/dashboard/inbox` in two tabs, dismiss a question in one: the other still
   shows it until a reload.

## Root Cause Analysis

1. The tests were written against the seed as if it were a disposable fixture, but the local stack
   is long-lived and shared with manual testing, and the pre-push hook never resets it. The
   escalate test has no teardown at all; the kb-search test selects "a row of the property" rather
   than "a row this test made", and the tenant token cannot insert or delete `kb_document`, so the
   previous fix (#53) could only change which row it picks, not own one.
2. Under read committed, the conditional `UPDATE ... where status = 'open'` re-evaluates after the
   lock wait and sees the first call's committed `answered` status. The double-submit check by
   `client_message_id` ran before the lock, when the first call's message was not yet visible, and
   is never repeated after it.
3. The function copies the form's limits nowhere: `btrim(answer)` is inserted as is, and
   `coalesce(faq_title, v_question.question)` can be up to 1000 characters while
   `kb_document.title` allows 200.
4. Column grant `update (status)` and `unanswered_question_update_member` are needed because the
   answer function is security invoker, but nothing ties `answered` to the existence of an answer;
   the trigger only checks the transition shape.
5. `handleGuestReplyFailure` runs in Inngest's `onFailure` with a fresh state and always saves the
   generic text; it never looks at `unanswered_question`.
6. `/dashboard/inbox/page.tsx` renders once on the server; only `InboxBadge` subscribes to
   Realtime.

## Relevant Files

Use these files to fix the bug:

- `docs/design/multi-tenant.md` - D3 (idempotency), D9 (escalation and inbox) and the testing plan;
  the reviewer checks the migration against it.
- `supabase/migrations/20261215154834_unanswered_question_inbox.sql` - the applied definitions of
  `answer_unanswered_question`, `private.unanswered_question_before_write`, the grants and
  policies. Read only; never edited.
- `supabase/migrations/20261215164115_outbox_notifications.sql` - triggers on
  `unanswered_question` and host message inserts that the new order of operations must keep firing
  once (`outbox_on_host_message_insert`).
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `tests.authenticate_as`.
- `supabase/tests/answer_unanswered_question.test.sql`, `supabase/tests/unanswered_question.test.sql`
  - existing coverage that must keep passing (dismiss by direct update, teammate race,
    rollback); models for the new pgTAP file.
- `supabase/app_docs/unanswered-question-inbox.md` - doc of the function and the trigger, to update.
- `apps/guest-communication-agent/AGENTS.md` - tool tiers, step and span rules.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - `handleGuestReplyFailure`.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `AgentStore`, add `isEscalated`.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - `FALLBACK_REPLY_TEXT`; add
  `HOLDING_REPLY_TEXT` next to it.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - harness that
  builds the `AgentStore`; add the failure-after-escalation case.
- `apps/guest-communication-agent/tests/tenant-agent/fake-agent-db.ts` - fake resolver; answer the
  `unanswered_question` read and remember a recorded escalation.
- `apps/guest-communication-agent/tests/tenant-agent/agent-db.unit.test.ts` - query-shape tests of
  the store.
- `apps/guest-communication-agent/tests/tenant-agent/escalate.integration.test.ts` - rewrite onto
  the fixture.
- `apps/guest-communication-agent/tests/tenant-agent/kb-search.integration.test.ts` - rewrite onto
  the fixture.
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts` - anon URL, anon key and
  signing key for the token-based clients.
- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts` - test-only, local-only
  service role access, reused by the fixture.
- `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts`,
  `apps/guest-communication-agent/tests/tenant-agent/agent-token.integration.test.ts` - checked for
  the same problems (none).
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`,
  `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md` - document the
  holding fallback.
- `apps/web/AGENTS.md` - client components never write; anon key only; `@/` imports.
- `apps/web/src/lib/open-questions-subscription.ts` and its `.unit.test.ts` - the Realtime
  subscription to generalize.
- `apps/web/src/app/dashboard/inbox-badge.tsx` - current consumer, unchanged behaviour.
- `apps/web/src/app/dashboard/inbox/page.tsx` - mounts the live refresh.
- `apps/web/src/lib/inbox.ts` - `dismissQuestion` (direct update, keeps working) and
  `answerQuestion` (maps the RPC result).
- `apps/web/app_docs/host-inbox.md` - document the live list.
- `apps/web/tests/integration/*.integration.test.ts` - checked for the same problems (see Notes).

### New Files

- `supabase/migrations/<timestamp>_unanswered_question_answer_follow_ups.sql` - created with
  `yarn supabase migration new unanswered_question_answer_follow_ups`.
- `supabase/tests/answer_unanswered_question_follow_ups.test.sql` - pgTAP for items 2, 3 and 4.
- `apps/guest-communication-agent/tests/tenant-agent/fixture-tenant.ts` - service-role fixture
  tenant create and delete, test-only.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx` - client component that refreshes the
  inbox route on question changes.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration: answer function and status trigger

- `yarn supabase migration new unanswered_question_answer_follow_ups` (its timestamp sorts after
  `20261215164115`). Never edit an applied migration.
- Header comment: issue #58, items 2, 3 and 4, what changes and why, no em-dashes.
- `create or replace function private.unanswered_question_before_write()`: the body of the applied
  version, plus, inside the `if new.status is distinct from old.status` branch after the
  transition check:
  ```sql
  if new.status = 'answered' and current_user = 'authenticated' and not exists (
    select 1 from public.message m
    where m.tenant_id = old.tenant_id
      and m.conversation_id = old.conversation_id
      and m.reply_to_message_id = old.message_id
      and m.role = 'host'
  ) then
    raise exception 'a question is answered by a host message; use answer_unanswered_question'
      using errcode = '23514';
  end if;
  ```
  Keep `security invoker`, `set search_path = ''`, and re-run
  `revoke all on function private.unanswered_question_before_write() from public;`. The trigger
  itself is unchanged (it points at the function by name). `service_role` and `postgres` keep the
  old rules (tests and maintenance), as the applied comment says.
- `create or replace function public.answer_unanswered_question(...)` with the same signature,
  `security invoker`, `set search_path = ''`, body in this order:
  1. `auth.uid()` null: 42501 (as today).
  2. `v_answer := btrim(answer)`; if `v_answer is null or char_length(v_answer) not between 1 and 4000`:
     `raise exception 'the answer must be 1 to 4000 characters' using errcode = '22023'`.
  3. Read the question under RLS; not found: 42501 (as today).
  4. Host message by `(conversation_id, client_message_id, role = 'host')`: if found, go to the
     result (fast path for a sequential double submit).
  5. `select q.status into v_status from public.unanswered_question q where q.id = v_question.id for update;`
     (row lock; under read committed it returns the latest committed version after a wait).
  6. Host message by `(conversation_id, client_message_id, role = 'host')` again: if found, go to
     the result (the lock-wait double submit: the first call committed while this one waited).
  7. `v_status <> 'open'`: return `{"status":"already_answered"}` (a teammate won; nothing was
     written by this call).
  8. Insert the host message (`content = v_answer`, `reply_to_message_id = v_question.message_id`,
     `on conflict on constraint message_conversation_id_client_message_id_key do nothing`), read
     its id.
  9. `update public.unanswered_question set status = 'answered' where id = v_question.id;` (the
     trigger now finds the host message of step 8).
  10. `save_to_kb`: as today, except the title is
      `btrim(coalesce(faq_title, left(btrim(v_question.question), 200)))` and the body defaults to
      `v_answer`.
  11. Result: the same jsonb as today (`status`, `message_id`, `kb_document_id`,
      `kb_content_hash`, `kb_updated_at`).
      Use `goto`-free plpgsql: wrap steps 5 to 10 in `if v_message_id is null then ... end if;` with
      the second lookup inside.
- Re-state `comment on function` for both functions (mention the lock-wait double submit and the
  answer check). Grants survive `create or replace`; restate
  `revoke all ... from public, anon; grant execute ... to authenticated;` anyway so the file reads
  standalone.
- No grant or policy change: `update (status)` stays (the invoker function and `select ... for
update` need it); `answered_by` and `answered_at` remain ungranted.

### 2. pgTAP for the migration

- New `supabase/tests/answer_unanswered_question_follow_ups.test.sql`, modelled on
  `answer_unanswered_question.test.sql` (`begin; select plan(n); select tests.seed_two_tenants();`
  ... `select * from finish(); rollback;`). Seed extra guest messages and questions in
  conversation A as postgres, including one whose question is `repeat('q', 1000)`.
- Cases (as owner A unless noted):
  - Double submit: two calls with the same `client_message_id` both return `status = 'answered'`
    and the same `message_id`; exactly one host message with that `client_message_id`; the
    question is `answered` once (`answered_at` unchanged by the second call).
  - A second call with a different `client_message_id` after the first answer returns
    `already_answered` and inserts no message (guards the new insert-before-update order).
  - `throws_ok` 22023 for `''`, `'   '` and `repeat('a', 4001)`; `repeat('a', 4000)` succeeds.
    After each failed call the question is still `open` and no host message exists.
  - `save_to_kb = true`, `faq_title` null, 1000-character question: succeeds; the FAQ title is
    200 characters (`char_length(title) = 200`).
  - Direct `update public.unanswered_question set status = 'answered'` as owner A: `throws_ok`
    23514; the row stays `open`.
  - Same as staff A (a non-owner member) to cover "members": `throws_ok` 23514.
  - Direct `update ... set status = 'dismissed' where status = 'open'` as owner A still works and
    sets `answered_by` to owner A.
  - `answer_unanswered_question` still works on another open question (status `answered`, one
    host message replying to the guest message).
- The lock-wait path cannot be shown inside one pgTAP transaction; it is covered by the
  integration test of task 5.

### 3. Run the database tests

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`: the new file and every
  existing file pass (`answer_unanswered_question.test.sql`, `unanswered_question.test.sql`,
  `inbox_questions.test.sql`, `outbox.test.sql` included).

### 4. Fixture helper for the agent integration tests

- New `apps/guest-communication-agent/tests/tenant-agent/fixture-tenant.ts`, header comment:
  test-only, local-only, service role through `../outbox/local-service-stack` for setup and
  teardown only; the code under test keeps using anon key, minted tokens or a user session.
- `createFixtureTenant(service: SupabaseClient, options?: { host?: boolean })` inserts, with
  `randomUUID()` ids: `tenant` (`plan = 'pro'`, name `Fixture <short id>`), `property`
  (`timezone = 'Europe/Lisbon'`), `property_unit` (`chat_enabled = true`, fields as in
  `supabase/seed.sql`), and with `host: true` an auth user via
  `service.auth.admin.createUser({ email, password, email_confirm: true })` plus a `tenant_member`
  owner row. Returns `{ tenantId, propertyId, unitId, host?: { email, password, userId } }`.
- `deleteFixture(service, { tenantIds, userIds })`: deletes the tenants (cascade), then each auth
  user with `service.auth.admin.deleteUser(id)` (cascades `guest`), and returns the leftover counts
  of `unanswered_question`, `conversation`, `message`, `kb_document` for those tenants and of
  `guest` for those users, so callers can assert all zero.

### 5. Rewrite `escalate.integration.test.ts`

- Skip unless both `localAgentStack()` and `localServiceStack()` are ready (warn with the reason,
  as today). Drop `DEMO_TENANT_ID` and `DEMO_CHAT_UNIT_ID`.
- `beforeAll`: `createFixtureTenant(service, { host: true })`. Record every user id: the guests
  from `signUp` (`data.user.id`) and the fixture host.
- `afterAll`: `deleteFixture(...)`, then `expect` every leftover count to be 0.
- Existing case, on the fixture unit and tenant: one question per guest message, the other
  conversation's token cannot escalate it. Add
  `expect(await store.isEscalated(first.messageId)).toBe(true)` and
  `expect(await otherStore.isEscalated(other.messageId)).toBe(false)`.
- New case "a double submit by the same host returns the first answer, also when both calls race":
  sign the fixture host in with `signInWithPassword` on an anon client; read the question id;
  run `Promise.all` of two `answer_unanswered_question` calls with the same `client_message_id`;
  both return `status: 'answered'` with the same `message_id`; the host's
  `from("message").select("id").eq("client_message_id", id)` returns one row. This fails on the
  unfixed function (the waiting call returns `already_answered`).
- Update the header comment: the test owns its tenant, unit, guests and questions and deletes them.

### 6. Rewrite `kb-search.integration.test.ts`

- Skip unless both stacks are ready. Drop the seeded `TENANT_1` / `TENANT_2` constants.
- `beforeAll`: two `createFixtureTenant(service)` calls; insert one whole-property `kb_document`
  per tenant with the service role (`title`, `body`, `kind = 'manual'` or the default) and read
  back `id` and `content_hash`.
- Keep every assertion of today (compare-and-set refuses a wrong hash, accepts the right one,
  cross-tenant update returns 0 rows, `match_kb` isolation by ids, tenant token cannot edit the
  body: 42501), aimed at the fixture rows.
- `afterAll`: `deleteFixture(...)` and assert zero leftovers. No seeded `kb_document` is read or
  written any more.

### 7. Holding fallback in the guest reply

- `prompt.ts`: `export const HOLDING_REPLY_TEXT = "The host has been asked and will reply here.";`
  next to `FALLBACK_REPLY_TEXT`.
- `agent-db.ts`: add `isEscalated(messageId: string): Promise<boolean>` to `AgentStore` and
  `createAgentStore`:
  `client().from("unanswered_question").select("id").eq("message_id", messageId).maybeSingle()`,
  `failOn(error, "reading the escalation")`, return `data !== null`. Add it to the returned object.
- `guest-reply.ts` `handleGuestReplyFailure`: inside the existing `save-fallback-reply` step,
  after the `check`, `const escalated = await deps.store.isEscalated(data.message_id);` and save
  `escalated ? HOLDING_REPLY_TEXT : FALLBACK_REPLY_TEXT` (turn unchanged, `fallback: true`).
  Update the comment above the function in one line.
- `fake-agent-db.ts`: `FakeState.escalated?: boolean`; `rpc:record_unanswered_question` sets
  `state.escalated = true`; new `case "unanswered_question"` returns
  `ok(state.escalated ? { id: IDS.questionId } : null)`.
- `guest-reply.unit.test.ts`: add `isEscalated` to the harness store (pass-through spy). New case
  in `describe("handleGuestReplyFailure")`: "saves the holding reply when the escalation was
  saved before the model failed": `generateReply` resolves `escalateReply(0)` then rejects;
  `runGuestReply` rejects; `handleGuestReplyFailure` with a fresh `memoizingStep()` saves
  `HOLDING_REPLY_TEXT` with `fallback: true`. The existing "saves exactly one fallback reply"
  keeps `FALLBACK_REPLY_TEXT` (no escalation).
- `agent-db.unit.test.ts`: `isEscalated` queries `unanswered_question` by `message_id` and maps a
  row to true and null to false.

### 8. Live inbox list

- `apps/web/src/lib/open-questions-subscription.ts`: extract
  `export function subscribeToQuestionChanges(supabase, topic: string, onChange: () => void): () => void`
  (the current session, `setAuth`, channel `topic` with `postgres_changes` `event: "*"` on
  `public.unanswered_question`, `onChange` on every change and on every `SUBSCRIBED`, cleanup
  removes the channel and silences callbacks). `subscribeToOpenQuestions` becomes
  `subscribeToQuestionChanges(supabase, "unanswered_question:open", recount)` with the same
  behaviour. Two topics, because the badge and the list live in the same tab on one browser
  client.
- New `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx` (`"use client"`): `useRouter()`;
  `useEffect(() => subscribeToQuestionChanges(createClient(), "unanswered_question:inbox", () => router.refresh()), [router]);`
  renders `null`. Comment: Realtime is an external system; a refresh re-runs `inbox_questions`
  under RLS; the SUBSCRIBED refresh also catches changes between the server render and the join.
  It only reads, so it respects "never write from a client component".
- `page.tsx`: render `<InboxLiveRefresh />` inside `<main>`.
- `open-questions-subscription.unit.test.ts`: cases for `subscribeToQuestionChanges` (uses the
  given topic, calls `onChange` on SUBSCRIBED and on a change, never after cleanup, removes the
  channel); existing `subscribeToOpenQuestions` cases unchanged and passing.

### 9. Review-phase browser evidence (no E2E suite)

The profile says E2E: none and the `web` dev server stays off, so there is no spec to add.
The reviewer checks it from the diff and the unit tests. When a browser review is possible: as
`host@test.local`, open `/dashboard/inbox` in two tabs at desktop width (1280x800). Dismiss or
answer a question in tab A: within a few seconds it disappears from tab B without a reload, and the
badge in both tabs drops by one. A new escalation appears in both tabs. Viewport does not matter
for this behaviour; desktop is enough.

### 10. Documentation

- `supabase/app_docs/unanswered-question-inbox.md`: the lock-then-recheck order, the 22023 answer
  check, the 200-character title fallback, and "answered requires a host reply" (direct update to
  `answered` refused with 23514; dismiss is still a direct update).
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` and
  `tenant-agent-escalate-to-host.md`: the holding fallback and `isEscalated`; the integration
  tests own a fixture tenant.
- `apps/web/app_docs/host-inbox.md`: the list refreshes live (`InboxLiveRefresh`,
  `subscribeToQuestionChanges`).
- No new doc, so no new `docs/conditional-docs.md` entry; add "When writing an agent integration
  test that needs its own tenant (`fixture-tenant.ts`)" as a condition of the
  `tenant-agent-escalate-to-host.md` entry.

### 11. Validation

Run every command in `Validation Commands`, then the acceptance check from Notes twice.

## Test Coverage

- pgTAP `supabase/tests/answer_unanswered_question_follow_ups.test.sql`: catches a repeat
  `client_message_id` returning anything but the first result, an empty or over-long answer being
  stored, the fallback FAQ title breaking the 200-character check, and a member closing a question
  as `answered` without a host message. Each fails against the applied function and trigger.
- Integration (Vitest, local Supabase) in `escalate.integration.test.ts`: the concurrent double
  submit returns `answered` twice with one message (fails today: the waiting call returns
  `already_answered`); the `afterAll` leftover assertions catch any row the test leaves behind.
- Integration `kb-search.integration.test.ts`: same isolation assertions on fixture rows; its
  teardown assertion fails if a fixture row remains, and it no longer touches seeded rows.
- Unit `guest-reply.unit.test.ts`: failure after a saved escalation saves `HOLDING_REPLY_TEXT`
  (fails today: saves `FALLBACK_REPLY_TEXT`). `agent-db.unit.test.ts` covers `isEscalated`.
- Unit `open-questions-subscription.unit.test.ts`: `subscribeToQuestionChanges` calls back on
  every change and SUBSCRIBED (the function does not exist today). The `router.refresh()` wiring
  in `InboxLiveRefresh` is three lines with no logic and gets no component test; the review phase
  checks it (task 9).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local stack for the database and integration tests (idempotent).
- `yarn supabase db reset` - applies the new migration on top of the applied ones and reloads the seed.
- `yarn supabase test db` - every pgTAP file, including the new follow-ups file.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of the store, tests and component.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint, including `@/` import rules in `apps/web`.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no dead exports (`subscribeToQuestionChanges`, `HOLDING_REPLY_TEXT`, the fixture helper are all used).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit and integration tests (integration runs against the local stack started above).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - a second run: must pass again and leave the database as after the first (acceptance check below).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - build.
- `rg -n "\x{2014}" supabase/migrations supabase/tests apps/guest-communication-agent/src apps/guest-communication-agent/tests apps/web/src specs` returns nothing - no em-dashes.
- `git diff --name-only origin/develop -- supabase/migrations` lists only the new migration - no applied migration edited.

## Notes

- **Acceptance check (describe it in the PR).** Before and after each of two full test runs, read
  only, local container:
  ```
  docker exec supabase_db_host-issebya psql -U postgres -At -c "select
    (select md5(coalesce(string_agg(q::text, ',' order by q.id), '')) from public.unanswered_question q),
    (select md5(coalesce(string_agg(c::text, ',' order by c.id), '')) from public.conversation c),
    (select md5(coalesce(string_agg(m::text, ',' order by m.id), '')) from public.message m),
    (select md5(coalesce(string_agg(g::text, ',' order by g.id), '')) from public.guest g),
    (select md5(coalesce(string_agg(k.id || coalesce(k.embedding::text, '') || coalesce(k.embedded_hash, ''), ',' order by k.id), '')) from public.kb_document k)"
  ```
  With `--filter=./apps/guest-communication-agent` all five hashes are identical before and after.
  With the `apps/web` tests included, the `unanswered_question` and `kb_document` hashes are
  identical; see the next note for the other three.
- **Other integration tests checked.** `agent-token.integration.test.ts`: reads only.
  `outbox.integration.test.ts`: inserts its own outbox rows and deletes them in `afterAll`.
  `apps/web/tests/integration/*`: none creates an unanswered question or writes an embedding, so
  neither problem of item 1 applies and the inbox and badge stay unchanged. `host-content` and
  `login` delete the properties they create. They do leave fresh guest logins, their `guest` rows
  and guest conversations and messages on the seeded Sea View unit (`login`, `guest-messages`).
  Deleting those needs the service role, which `apps/web/AGENTS.md` forbids in web integration
  tests, or a guest self-delete feature, which is product scope. Do not work around that rule;
  report it in the PR and propose a follow-up issue (for example: move those guest flows onto a
  web test fixture once a local-only cleanup path is agreed).
- **Service role in agent tests.** Only setup and teardown use it, through the existing
  `tests/outbox/local-service-stack.ts` (local URL enforced, key read from
  `yarn supabase status -o env`, never logged). Agent app code under `src/` is unchanged in this
  respect.
- **Why not revoke `update (status)`.** The answer function is security invoker on purpose (RLS on
  the message insert, the kb insert and the write guard all apply to the host), so it needs the
  column privilege, and `select ... for update` needs an UPDATE privilege too. Revoking it would
  force both functions to become security definer and re-implement those checks. The trigger rule
  "answered requires a host reply" closes the hole with less change; dismiss already matches the
  issue's "open to dismissed with answered_by = auth.uid()" option via the trigger.
- **Ordering hazard.** Inserting the host message before the `UPDATE` is safe only because of the
  `for update` lock and the `status` check before it; keep them in that order. The pgTAP case
  "another client id after the answer returns already_answered and inserts no message" guards it.
- No new dependency. No dev server is started. No hosted Supabase command.
