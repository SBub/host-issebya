# Bug: Guest message insert does not re-check chat availability and membership

## Metadata

issue_number: `24`
adw_id: `20e1288c`
issue_json: `{"number":24,"title":"Guest message insert re-checks chat availability and membership"}`

## Bug Description

Chat rules are enforced only when a conversation is opened: `public.ensure_conversation` and the
`conversation_insert_guest` policy both require `public.unit_chat_available(unit)` and refuse a
member of the unit's tenant (`tenant_id not in (select private.member_tenant_ids())`). Sending a
message is a separate action with its own policy, `message_insert_guest` (latest version in
`supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql`), and that policy
only checks that the conversation belongs to the caller's guest row.

Actual: once a conversation exists, a guest can keep inserting `role = 'guest'` messages through
PostgREST (public anon key plus their own JWT) after:

1. the host sets `property_unit.chat_enabled = false`, or the tenant plan drops to `free`;
2. the unit is deleted (the conversation survives with `property_unit_id` null);
3. the guest becomes an owner or staff member of the conversation's tenant (members may not chat
   on their own tenant's units, #22).

Expected: each of those inserts is refused with 42501. Reading the existing messages keeps
working (only inserts are blocked). From M1 every guest message triggers the agent and bills the
tenant, so this must be closed before M1.

Web nits from the #22 review, in the same issue:

- `apps/web/src/app/stay/[unitId]/actions.ts` recognises the two 42501 refusals of
  `ensure_conversation` by matching `error.message` text, so a reworded message turns an expected
  refusal into a thrown 500. It must match by error code.
- `/stay/[unitId]` is only tested through its helpers (`stayChatView`); there is no test that
  renders the page itself.

## Problem Statement

`message_insert_guest` lacks two conditions the conversation insert path already has: the
conversation's unit must have chat available (which also refuses a null unit), and the inserting
user must not be a member of the conversation's tenant. The rule is checked where the action
starts, not where it happens.

## Solution Statement

Add one new migration that drops and recreates `message_insert_guest`, keeping every existing
condition and adding:

- inside the conversation subquery: `c.property_unit_id is not null and
public.unit_chat_available(c.property_unit_id)`;
- at the top level: `tenant_id not in (select private.member_tenant_ids())`.

Both helpers already exist, are `security definer` with `set search_path = ''`, read no table that
has a policy pointing back at `message`, and return only a boolean or the caller's own tenant ids,
so no recursion and no new definer leak. No new function is created.

Web: in `startChat`, treat any 42501 from `ensure_conversation` as "the page decides" and redirect
to the stay page (both known 42501 branches already did exactly that; the user-is-null 42501
cannot happen because the action checks the user first). Add a unit test for that, and a unit test
that renders the `/stay/[unitId]` page with a fake Supabase client for chat available, chat off
and member of the tenant.

## Steps to Reproduce

1. `yarn supabase start && yarn supabase db reset`.
2. In a psql session on the local database (`yarn supabase status -o env` gives the DB URL), run
   in one transaction:
   ```sql
   begin;
   select tests.seed_two_tenants();
   update public.tenant set plan = 'pro';
   update public.property_unit set chat_enabled = true;
   update public.property_unit set chat_enabled = false
     where id = '00000000-0000-0000-0002-00000000000a';
   select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
   insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
   values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
     'guest', 'still here', gen_random_uuid());
   rollback;
   ```
   (the `tests` schema exists after one `yarn supabase test db` run.)
3. The insert succeeds although chat is off. The same happens with plan `free`, with the unit
   deleted, or after `insert into public.tenant_member` of user `...d1` as staff of tenant A.
4. The new pgTAP file below automates exactly this and fails against the current policy.

## Root Cause Analysis

`message_insert_guest` was written (20261210205602, then 20261213154207, then 20261214094327)
before chat availability (#19) and the member self-chat rule (#22) existed, and those two issues
only added their checks to `ensure_conversation` and `conversation_insert_guest`. The message
policy's only link to the conversation is ownership (`guest_id in private.current_guest_ids()`),
so any state change after the conversation is created (unit flag, plan, unit delete with
`on delete set null (property_unit_id)`, new membership) is invisible to it.

The web nit has its own small root cause: `actions.ts` compares `error.message` to literal
strings, so the contract with the database is the wording instead of the SQLSTATE.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`: repository conventions (yarn only, conventional commits, lefthook).
- `.adw/project.md`: commands, Protected rules (new migration only, local Supabase only).
- `docs/design/multi-tenant.md`: section 9 "Hosts and guests" and D8 (chat opt-in, plan gating),
  testing plan (isolation tests per table).
- `docs/conditional-docs.md`: index; matching entries listed below.
- `supabase/app_docs/guest-conversation-agent-rls.md`: matches "adding or changing a policy for
  guests", "inserting messages", "touching chat availability". The `message` row of its policy
  table (line ~143) and the #22 note (line ~257) describe `message_insert_guest`.
- `supabase/app_docs/tenant-core-schema.md`: matches "changing an RLS policy or a migration";
  explains `private.member_tenant_ids()` and why the helpers avoid recursion.
- `apps/web/AGENTS.md` and `apps/web/app_docs/login.md`: web rules; `login.md` line ~41 and
  ~145 to 155 describe how `startChat` handles the 42501 refusals and how `/stay` picks its view.
- `supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql`: current
  `message_insert_guest`, plus the `conversation_insert_guest` it must mirror. Never edit it.
- `supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql`: `public.unit_chat_available`
  (security definer, false for an unknown or null unit).
- `supabase/migrations/20261210140108_tenant_core_rls.sql`: `private.member_tenant_ids()`.
- `supabase/migrations/20261213154207_close_guest_side_holes.sql`: `on delete set null
(property_unit_id)` on the conversation FK (unit delete keeps the thread with a null unit).
- `supabase/tests/00000-test-helpers.sql`: fixture. Tenants default to plan `free` and units to
  `chat_enabled = false`, so guest inserts in the seed are refused once the fix lands unless a
  test turns chat on.
- `supabase/tests/message.test.sql`: existing message policy tests; its two guest `lives_ok`
  inserts into conversation A run without chat available and must get a setup line.
- `supabase/tests/ensure_conversation.test.sql`: already turns chat on for tenant A before its
  guest insert; must keep passing unchanged.
- `supabase/tests/chat_availability.test.sql`, `supabase/tests/own_unit_chat.test.sql`: models
  for the new test (setup with `update public.tenant set plan = 'pro'`, `chat_enabled = true`).
- `apps/web/src/app/stay/[unitId]/actions.ts`: the message-text matching to replace.
- `apps/web/src/app/stay/[unitId]/page.tsx`: the page to render in the new test.
- `apps/web/src/lib/profiles.ts` (`isOwnUnit`, `loadGuestProfile`) and
  `apps/web/src/lib/stay-view.ts` (`OWN_PROPERTY_TEXT`, `stayChatView`): the queries the fake
  client must answer and the text to assert.
- `apps/web/vitest.config.ts`: runs `src/**/*.unit.test.ts` in the node environment.
- `knip.json`: `apps/web` entry already includes `src/**/*.test.ts`, so new test files need no
  config change.

### New Files

- `supabase/migrations/<timestamp>_guest_message_insert_rechecks_chat.sql` (created with
  `yarn supabase migration new guest_message_insert_rechecks_chat`).
- `supabase/tests/guest_message_chat_rules.test.sql`: pgTAP regression test for this bug.
- `apps/web/src/app/stay/[unitId]/actions.unit.test.ts`: `startChat` handles 42501 by code.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts`: renders `/stay/[unitId]`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing pgTAP test first

- Create `supabase/tests/guest_message_chat_rules.test.sql`, header comment naming issue #24 and
  "a guest message insert re-checks chat availability and membership; reads are unaffected".
- `begin; select plan(N); select tests.seed_two_tenants();` then, as postgres:
  `update public.tenant set plan = 'pro'; update public.property_unit set chat_enabled = true;`
- Each step below changes state as postgres (`tests.clear_authentication()`), then acts as guest X
  (`tests.authenticate_as('00000000-0000-0000-0000-0000000000d1')`) inserting into conversation A
  (`tenant 00000000-0000-0000-0000-00000000000a`, conversation
  `00000000-0000-0000-0004-00000000000a`, `role 'guest'`, `client_message_id gen_random_uuid()`):
  1. chat available: `lives_ok` "guest X posts into their own conversation while chat is
     available".
  2. `update public.property_unit set chat_enabled = false where id =
'00000000-0000-0000-0002-00000000000a'`: `throws_ok(..., '42501', null, ...)` "chat off on
     the unit refuses the guest insert"; then, still as guest X, `results_eq`/`is` on
     `select count(*) from public.message where conversation_id = <A>` equal to 3 (2 seeded + 1
     from step 1): "guest X still reads the thread with chat off".
  3. turn chat back on, `update public.tenant set plan = 'free' where id = <tenant A>`:
     `throws_ok 42501` "a free plan refuses the guest insert".
  4. plan back to `pro`: `lives_ok` "chat available again: guest X posts" (proves steps 2 and 3
     were refused by the flag and plan, not by something else).
  5. `insert into public.tenant_member (tenant_id, user_id, role) values (<tenant A>,
'00000000-0000-0000-0000-0000000000d1', 'staff')`: `throws_ok 42501` "guest X, now staff of
     tenant A, cannot post into their old thread"; then `delete from public.tenant_member where
user_id = '...d1'` as postgres.
  6. `delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'` (the
     conversation keeps `property_unit_id` null): `throws_ok 42501` "a conversation whose unit was
     deleted takes no new guest message"; guest X still reads the thread (count 4).
  7. Guest Y (`...d2`) into conversation B (seeded with `property_unit_id` null, tenant B on
     `pro`, unit B chat on): `throws_ok 42501` "a conversation without a unit takes no guest
     message even when the tenant has chat".
- Final check as postgres: `is(count of role = 'guest' messages in conversation A, 3)` (1 seeded
  guest message plus the inserts of steps 1 and 4; every refused insert left no row).
- `select * from finish(); rollback;`. Set `plan(N)` to the exact number of assertions.
- Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db` and confirm the
  `throws_ok` assertions of steps 2, 3, 5, 6 and 7 fail against the current policy.

### 2. Add the migration

- `yarn supabase migration new guest_message_insert_rechecks_chat`; check its timestamp sorts
  after `20261214094327`.
- Header comment: issue #24, docs/design/multi-tenant.md section 9 "Hosts and guests" and D8;
  "check a rule where the action happens"; a guest message insert now also requires chat
  available on the conversation's unit (a null unit, after the unit is deleted, takes no new guest
  message) and refuses a member of the conversation's tenant. Reads are unchanged. Both helpers
  are existing security definer functions that read no table whose policy reads `message`, so no
  recursion.
- Body:
  ```sql
  drop policy message_insert_guest on public.message;

  create policy message_insert_guest on public.message
    for insert to authenticated
    with check (
      role = 'guest'
      and reply_to_message_id is null
      and read_at is null
      and created_at = now()
      and tenant_id not in (select private.member_tenant_ids())
      and (tenant_id, conversation_id) in (
        select c.tenant_id, c.id from public.conversation c
        where c.guest_id in (select private.current_guest_ids())
          and c.property_unit_id is not null
          and public.unit_chat_available(c.property_unit_id)
      )
    );
  ```
- No other policy, grant or function changes. No em-dashes.

### 3. Keep the existing message tests meaningful

- In `supabase/tests/message.test.sql`, right after `select tests.seed_two_tenants();`, add a
  comment and setup (as postgres) so its guest `lives_ok` cases still test what they name:
  ```sql
  -- Chat is available on unit A and unit B (issue #24: a guest insert needs it), so only the
  -- message rules decide; guest_message_chat_rules.test.sql covers the refusals.
  update public.tenant set plan = 'pro';
  update public.property_unit set chat_enabled = true;
  ```
- Do not change any assertion or the `plan(53)` count. `ensure_conversation.test.sql` and
  `message_turn.test.sql` need no change (the first already enables chat for tenant A, the second
  inserts as postgres).

### 4. Match `ensure_conversation` refusals by code in `startChat`

- In `apps/web/src/app/stay/[unitId]/actions.ts` replace the two message-text `if` blocks with one:
  ```ts
  if (conversation.error?.code === "42501") {
    // Chat is not available for the unit, or the caller is a member of its tenant: the page
    // reads the unit again and shows no chat or "This is your property".
    redirect(stayPath);
  }
  ```
  Keep the generic `throw` for any other error.

### 5. Unit test for `startChat`

- Create `apps/web/src/app/stay/[unitId]/actions.unit.test.ts` (Vitest, node):
  - `vi.mock("next/navigation")` with `redirect` and `notFound` that throw a recognisable error
    carrying the target (e.g. `new Error("REDIRECT:" + path)`), `vi.mock("next/cache")` with a
    `revalidatePath` `vi.fn()`, `vi.mock("@/lib/supabase/server")` returning a fake client with
    `auth.getUser` (a user) and `rpc` (`ensure_guest` ok, `ensure_conversation` configurable).
  - Cases: `ensure_conversation` returns `{ code: "42501", message: "any wording" }` -> rejects
    with the redirect to `/stay/<unitId>` (fails before step 4, which threw "Could not open the
    conversation"); returns `{ code: "P0002", ... }` -> rejects with "Could not open the
    conversation"; success -> `revalidatePath` called and redirect to `/stay/<unitId>`.

### 6. Unit test that renders `/stay/[unitId]`

- Create `apps/web/src/app/stay/[unitId]/page.unit.test.ts` (`.ts`, no JSX needed):
  - `vi.mock("@/lib/supabase/server")` with a fake client built per test: `rpc("get_public_unit")`
    returns one unit with the case's `chat_available`; `auth.getUser` returns a user; `from(table)`
    returns a small chainable stub (`select`, `eq`, `order`, `limit` return itself; `maybeSingle()`
    and awaiting the chain resolve to the case's `{ data, error: null }` for that table), and
    records which tables were queried.
  - `vi.mock("./actions", () => ({ startChat: vi.fn() }))` so `next/cache` is never loaded;
    `vi.mock("next/navigation")` with a throwing `notFound`.
  - Render with `renderToStaticMarkup(await StayPage({ params: Promise.resolve({ unitId }) }))`
    from `react-dom/server`.
  - Cases:
    - chat available, guest with a conversation and messages: markup has "Your conversation" and
      the message content, no `OWN_PROPERTY_TEXT`, no "Chat with us".
    - chat available, guest without a conversation: markup has "Chat with us".
    - chat off (`chat_available: false`), guest who has a conversation: no "Chat with us", no
      "Your conversation", no `OWN_PROPERTY_TEXT`; `conversation` and `message` were not queried.
    - member of the tenant (`property_unit` returns a row): markup has `OWN_PROPERTY_TEXT`, no
      "Chat with us"; `guest`, `conversation` and `message` were not queried.
  - Import `OWN_PROPERTY_TEXT` from `@/lib/stay-view` instead of repeating the string.

### 7. Documentation

- `supabase/app_docs/guest-conversation-agent-rls.md`: in the `message` row of the policy table,
  add to the guest insert "while `unit_chat_available` holds for the conversation's unit (not
  null) and the caller is not a member of its tenant"; add a short #24 note next to the #22 note.
- `apps/web/app_docs/login.md`: where it describes `startChat` (around line 41), say it redirects
  back on any 42501 from `ensure_conversation` (matched by code, not text).
- No new doc file, so `docs/conditional-docs.md` needs no new entry.

### 8. Browser coverage

- None added. The profile has no E2E suite and `web` is reviewed from the diff and test output;
  the page change is a code-path cleanup with identical rendering, covered by the page render
  test in step 6. The security fix is database-only and covered by pgTAP.

### 9. Run the Validation Commands

- Run every command below; all must pass.

## Test Coverage

- `supabase/tests/guest_message_chat_rules.test.sql` (pgTAP, as a real guest via
  `tests.authenticate_as`): fails against the current `message_insert_guest` (chat off, free plan,
  deleted unit, null unit and new staff membership all insert successfully) and passes after the
  migration; it also proves reads still work with chat off and after the unit delete. This is the
  regression test that stops the bug returning.
- `supabase/tests/message.test.sql` (pgTAP): unchanged assertions, setup turns chat on, so every
  existing message policy test still passes.
- `apps/web/src/app/stay/[unitId]/actions.unit.test.ts` (Vitest unit): a 42501 with any wording
  redirects to the stay page; fails against the message-text matching.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts` (Vitest unit): renders the page for chat
  available, chat off and member of the tenant. It passes before and after (the page is not
  changed); it is the coverage the issue asks for, not a regression test for the bug.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local database up (idempotent).
- `yarn supabase db reset` - rebuild from `supabase/migrations/` including the new migration.
- `yarn supabase test db` - all pgTAP files: the new `guest_message_chat_rules.test.sql` (run it
  once before step 2 to see it fail, then after to see it pass), `message.test.sql`,
  `ensure_conversation.test.sql`, `chat_availability.test.sql`, `own_unit_chat.test.sql` and the rest.
- `yarn turbo run typecheck --filter=./apps/web` - the new tests and `actions.ts` type-check.
- `yarn turbo run lint --filter=./apps/web` - lint the web changes.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused files or exports.
- `yarn turbo run test --filter=./apps/web` - Vitest unit tests (and the integration test against
  the running local Supabase).
- `yarn turbo run build --filter=./apps/web` - web build.
- `yarn turbo run build` - unfiltered build, since `supabase/` changed too.

## Notes

- Never edit `20261214094327_hosts_no_self_chat_drop_closed_status.sql` or any applied migration;
  the fix is the new migration only. Only local `supabase` commands from the profile.
- `tenant_id not in (select private.member_tenant_ids())` is safe with `not in`: the helper returns
  non-null `tenant_id`s, and an empty set yields true.
- `unit_chat_available` already returns false for a null id; the explicit `property_unit_id is not
null` mirrors `conversation_insert_guest` and states the deleted-unit rule.
- The `/stay` page already hides the thread when chat is off; it is not changed. The "reading old
  messages still works" acceptance is a database property and is asserted in pgTAP.
- No new dependency: `react-dom/server` comes with the existing `react-dom` dependency.
- Commits: `fix(db): ...` for the migration and pgTAP, `fix(web): ...` for the web change (or no
  scope for one commit spanning both), no `Co-Authored-By`.
