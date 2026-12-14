# Patch: complete the step 20 documentation for host profiles and chat opt-in

## Metadata

adw_id: `47bcedd1`
review_change_request: `Issue #1: Step 20 (Documentation) and the acceptance criterion 'Docs updated as listed' are mostly not implemented. Only apps/web/AGENTS.md and the .adw/project.md Protected line were changed. Make each documentation edit listed in spec step 20 (login.md, guest-conversation-agent-rls.md, tenant-core-schema.md, multi-tenant.md D2 UNIQUE row, apps/web/README.md, docs/conditional-docs.md), then run prettier and the em-dash grep. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-19-adw-47bcedd1-sdlc_planner-open-redirect-profiles-chat-optin.md`
**Issue:** Spec step 20 lists eight documentation edits. Only `apps/web/AGENTS.md` and the `.adw/project.md`
Protected line were made. The other six files are unchanged, so the acceptance criterion "Docs updated as listed"
fails. The later `/document` phase cannot cover them: it writes one feature doc and one index line, and it may not
edit `README.md`.
**Solution:** Make the six missing documentation edits, using only facts already in the branch:
`supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql`, `supabase/seed.sql`,
`apps/web/scripts/admin-set-plan.ts`, `apps/web/scripts/local-supabase-env.ts`, `apps/web/src/lib/routes.ts`,
`apps/web/src/lib/profiles.ts`, the new pages, and `apps/web/tests/integration/local-supabase.ts`. Change no code,
SQL or tests. Change no design decision.

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/login.md`
- `supabase/app_docs/guest-conversation-agent-rls.md`
- `supabase/app_docs/tenant-core-schema.md`
- `docs/design/multi-tenant.md` (one table row only)
- `apps/web/README.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Extend `apps/web/app_docs/login.md`

- Read the new code first: `src/lib/routes.ts`, `src/lib/profiles.ts`, `src/lib/safe-next.ts`, `src/app/account-menu.tsx`,
  `src/app/account/actions.ts`, `src/app/host/start/*`, `src/app/chats/page.tsx`, `src/app/dashboard/*`,
  `src/app/stay/[unitId]/*`, `scripts/admin-set-plan.ts`, `scripts/local-supabase-env.ts`, `tests/integration/local-supabase.ts`
  and `tests/integration/demo-seed.ts`. Describe only what they do.
- Near the top, add the spec path `specs/issue-19-adw-47bcedd1-sdlc_planner-open-redirect-profiles-chat-optin.md`
  next to the existing spec reference.
- Under `## Pages`, add or extend entries for `/host/start` ("List your property", calls `create_tenant`;
  a second tenant gets "this login already owns a tenant"), `/chats` ("My chats" for the guest profile),
  `/dashboard` (redirects a login with no tenant to `/host/start`; per-unit chat toggle on `property_unit.chat_enabled`)
  and `/stay/[unitId]` (shows "Chat with us" only when `get_public_unit` returns `chat_available`).
- Add `## Host and guest profiles`: one login can be a host (owner `tenant_member`) and a guest (`guest` row);
  the account menu in the layout picks its links from `src/lib/routes.ts`; log out is the server action in
  `src/app/account/actions.ts`; the `safeNextPath` open redirect fix (item 1) and the protected paths in the proxy.
- Add `## Admin plan script`: `yarn workspace web admin:set-plan --tenant <uuid> --plan free|pro`. Plans are `free`
  and `pro`; anything but `free` includes chat. It reads the service role key only from `yarn supabase status -o env`
  and refuses a non-local URL. It lives in `scripts/`, is never imported by `src/`, and M2 billing replaces it.
- Add `## Demo seed and click-through`: the fixed UUIDs from `supabase/seed.sql` as a table (host user
  `5eed0000-0000-4000-8000-0000000000a1` `host@test.local`, tenant `...000000000001` "Demo Host" plan `pro`, property
  `...000000000011` "Demo House", unit with chat `...000000000021` "Sea View Apartment", unit without chat
  `...000000000022` "Garden Apartment"; `guest@test.local` is not seeded, the OTP login creates it). Write the
  UUIDs in full. Steps: `yarn supabase db reset`, log in as `host@test.local` with the OTP from Mailpit
  (`http://127.0.0.1:54534`), open `/dashboard`, `/stay/5eed0000-0000-4000-8000-000000000021` (chat) and
  `/stay/5eed0000-0000-4000-8000-000000000022` (no chat), then log in as `guest@test.local` and press "Chat with us"
  on the first.
- Under `## Tests and how to run them`, explain how the integration test finds the stack: read
  `tests/integration/local-supabase.ts` and describe it (env from `yarn supabase status -o env` through
  `scripts/local-supabase-env.ts`, skip message when the stack is down), plus the `turbo.json` `web#test` cache opt-out.
- Under `## Migration and its four functions` (or a new section after it), note that
  `20261214081135_host_profiles_chat_opt_in.sql` changes `get_public_unit` (adds `chat_available`) and
  `ensure_conversation` (refuses an unavailable unit with 42501, reopens a closed conversation), and link to
  `supabase/app_docs/guest-conversation-agent-rls.md` for the details.

### Step 2: Extend `supabase/app_docs/guest-conversation-agent-rls.md`

- Add a section `## Chat availability, reply rule and reopen (migration 20261214081135)` before `## Tests`, covering:
  - Item 3, cross-reference only: one owned tenant per login, documented in `tenant-core-schema.md`.
  - Item 4: `property_unit.chat_enabled` (default false); `public.unit_chat_available(uuid)` is security definer,
    true only for an enabled unit of a tenant whose plan is not `free`, false for an unknown unit, granted to
    `anon` and `authenticated`, returns one boolean and lists nothing. `get_public_unit` returns `chat_available`
    (dropped and recreated because the return type changed). `ensure_conversation` raises 42501
    "chat is not available for this unit". `conversation_insert_guest` now also requires
    `property_unit_id is not null` and `unit_chat_available(property_unit_id)`, so a direct PostgREST insert
    cannot bypass the check. No grant change: owners and staff flip the flag through `property_unit_update_member`.
  - Item 8: trigger `message_reply_to_guest_message` (`private.ensure_reply_to_guest_message`, before insert or
    update of `reply_to_message_id`) raises 23514 when the target is not a guest message. Security invoker on
    purpose: RLS limits it to the caller's tenant, so it reveals no other tenant's rows and a cross-tenant attempt
    still fails with the RLS 42501; a missing target in that conversation hits the composite foreign key (23503).
  - Item 9: `private.reopen_closed_conversation(uuid)` is security definer on purpose: guests have no conversation
    UPDATE policy and must not get one (it would let them set `human` or `waiting_for_host`). It only turns the
    caller's own `closed` thread back to `open`; `human` and `waiting_for_host` stay as they are.
- Update the `## Policy shape` entry for `conversation_insert_guest` so it does not contradict the new policy.
- Under `## Tests`, add `supabase/tests/chat_availability.test.sql` and note the adapted files
  (`conversation`, `ensure_conversation`, `get_public_unit`, `message` tests).

### Step 3: Extend `supabase/app_docs/tenant-core-schema.md`

- Under `## Invariants`, add: the partial unique index `tenant_member_one_owned_tenant_per_user_key` on
  `tenant_member (user_id) where role = 'owner'` (a login owns at most one tenant; staff memberships are
  unconstrained). `public.create_tenant` checks first and raises 23505 "this login already owns a tenant"; under a
  race the index raises the same errcode and the whole call rolls back, so no orphan tenant is left.
- Under the tests section, add `supabase/tests/one_owned_tenant.test.sql` and the adapted
  `create_tenant.test.sql` and `tenant_invariants.test.sql`.

### Step 4: Add the D2 UNIQUE row and update `apps/web/README.md`

- In `docs/design/multi-tenant.md`, add one row to the "UNIQUE constraints and what each one prevents" table, right
  after `tenant_member (tenant_id, user_id)`: `` `tenant_member (user_id) where role = 'owner'` `` | "a login owning
  more than one tenant". Change nothing else in that file.
- In `apps/web/README.md`, under `## Pages` add `/host/start` and `/chats` (and the account menu); add a short
  `## Admin script` with the `yarn workspace web admin:set-plan --tenant <uuid> --plan free|pro` usage and the
  local-only guard; under `## Local setup` mention the demo seed (`yarn supabase db reset`, `host@test.local`) and
  link to `app_docs/login.md` for the UUIDs and the click-through.

### Step 5: Extend `docs/conditional-docs.md`, format and check

- `## apps/web` entry for `apps/web/app_docs/login.md`: add conditions "When changing host or guest profile routing,
  the account menu, `/host/start`, `/chats` or `src/lib/routes.ts`", "When running or changing `admin:set-plan`"
  and "When using or changing the demo seed (`supabase/seed.sql`)".
- `## supabase`: under `tenant-core-schema.md` add "When a login could own a second tenant (one owned tenant per
  login, `create_tenant` 23505)"; under `guest-conversation-agent-rls.md` add "When touching chat availability
  (`chat_enabled`, `unit_chat_available`, `conversation_insert_guest`)" and "When changing the reply trigger or
  reopening a conversation"; extend the inline `login.md` line to name `chat_available` and migration
  `20261214081135_host_profiles_chat_opt_in.sql`.
- Run `yarn prettier --write .`, then the em-dash grep below. Use plain hyphens and colons only.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - Markdown formatting across the repo.
- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'` - must print nothing.
- `yarn knip` - nothing new (docs only).
- `git diff origin/develop --name-only` - must list all six files above plus `apps/web/AGENTS.md` and `.adw/project.md`.
- `grep -n "5eed0000-0000-4000-8000-000000000021\|admin:set-plan\|/host/start\|/chats" apps/web/app_docs/login.md apps/web/README.md`
  and `grep -n "tenant_member_one_owned_tenant_per_user_key\|unit_chat_available\|reopen_closed_conversation\|ensure_reply_to_guest_message" supabase/app_docs/*.md`
  and `grep -n "where role = 'owner'" docs/design/multi-tenant.md` - each must match.

## Patch Scope

**Lines of code to change:** about 150 to 200 lines of Markdown, no code
**Risk level:** low
**Testing required:** prettier check, em-dash grep and knip; no code, SQL or test changes, so the unit, pgTAP and build runs from the main validation stay valid.
