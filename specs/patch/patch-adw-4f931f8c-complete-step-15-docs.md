# Patch: Write the spec step 15 documentation for the guest-reply agent and per-conversation token

## Metadata

adw_id: `4f931f8c`
review_change_request: `Issue #1: Spec step 15 (Documentation) is not in the diff. No file under docs/, */app_docs/ or any README changed. supabase/app_docs/guest-conversation-agent-rls.md still describes the agent token as tenant-wide; apps/web/app_docs/guest-messages.md:65 still says the agent's reply path is not part of the feature; apps/guest-communication-agent/README.md has no pointer to src/tenant-agent/; the local setup steps and hosted deploy checklist are not written. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-32-adw-4f931f8c-sdlc_planner-guest-reply-agent-token.md`
**Issue:** Step 15 of the spec was skipped. `git diff --stat origin/develop...HEAD` changes code,
tests, the migration and config only. After migration `20261214204355` the RLS feature doc is
wrong (agent policies on `conversation`, `message`, `message_turn`, `guest_memory` are no longer
tenant-wide), the web doc denies the reply path that now exists, the GCA README does not mention
`src/tenant-agent/`, and the local setup (signing key, stack restart) and hosted deploy checklist
required by issue #32 exist nowhere.
**Solution:** Docs only, no code change. Edit two existing feature docs and the GCA README, write
the new GCA feature doc `tenant-agent-guest-reply.md` on this branch (do not rely on the document
phase), and add its index entry. Every fact is taken from the code and migration already on this
branch. No em-dashes (use a hyphen, comma or colon).

## Files to Modify

Use these files to implement the patch:

- `supabase/app_docs/guest-conversation-agent-rls.md`
- `apps/web/app_docs/guest-messages.md`
- `apps/guest-communication-agent/README.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` (new)
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `supabase/app_docs/guest-conversation-agent-rls.md`

- Specifications list (after line 12): add two bullets,
  `specs/issue-32-adw-4f931f8c-sdlc_planner-guest-reply-agent-token.md` and
  `specs/patch/patch-adw-4f931f8c-complete-step-15-docs.md`, each in backticks like the others.
- Migrations list (after the `20261214122144` bullet): add
  `supabase/migrations/20261214204355_agent_conversation_token_reply.sql`: per-conversation agent
  token, narrowed agent policies, `save_assistant_reply`, `unanswered_guest_messages` and the
  sweeper index (issue #32, see below).
- `## Agent token` (lines 111-124): rewrite so it states that the claims are now `role =
authenticated`, `aud = authenticated`, top-level `tenant_id`, `conversation_id`, no `sub`, ES256
  with a `kid` header, `exp` at most 5 minutes after `iat`. Add `private.agent_conversation_id()`
  (sql, stable, invoker, empty `search_path`, execute to `authenticated` only): returns the
  `conversation_id` claim as uuid only when `sub` is null and `tenant_id` is not null, else null
  (a user token, or a tenant-only token with no `conversation_id`). Replace "Agent policies compare
  `tenant_id = ...`" with: agent policies on `tenant`, `property`, `property_unit`, `kb_document`
  compare `tenant_id` only; those on `conversation`, `message`, `message_turn`, `guest_memory`
  also require the token's conversation. Replace the "Minting the token ... is M1 work" paragraph
  with one line pointing to `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
  (minting, signing key, local setup, hosted checklist).
- `## Policy shape`: change the **agent** bullet to the tenant-wide form plus a new **agent
  conversation** bullet: `tenant_id = (select private.agent_tenant_id()) and conversation_id =
(select private.agent_conversation_id())` (`id = ...` on `conversation`; on `guest_memory`,
  `guest_id in (select c.guest_id from public.conversation c where c.id = (select
private.agent_conversation_id()) and c.tenant_id = guest_memory.tenant_id)`).
- Policy table, Agent token column: `conversation` becomes "select, update the token's
  conversation only"; `message` "select the token's conversation; insert `role = 'assistant'` into
  it"; `message_turn` "select the token's conversation; insert for an `assistant` message of it";
  `guest_memory` "select, insert, update only for the guest of the token's conversation"; `guest`
  "select the guest of the token's conversation (through `conversation` RLS)". `tenant`,
  `property`, `property_unit`, `kb_document` unchanged (tenant-wide). Keep the table aligned
  (prettier rewrites it).
- Update the `guest_memory` bullet under the table (line 165) to say the agent policies now check
  the token's conversation.
- Add a section `## Per-conversation agent token, assistant reply and sweeper (migration 20261214204355)`
  before `## Tests`, with bullets:
  - Why: D4 decision M1.3, a bug or prompt injection in one chat cannot read another guest's
    thread of the same host.
  - The four narrowed policy pairs as above; the four tenant-wide ones left as they were.
  - `public.save_assistant_reply(reply_to_message_id uuid, content text, turn jsonb) returns
public.message`: plpgsql, security invoker, empty `search_path`; raises `42501` when the token
    has no tenant or conversation, or when the guest message is not visible; returns the existing
    assistant reply when there is one; otherwise inserts the assistant row (tenant and conversation
    from the guest row, `on conflict (reply_to_message_id) where role = 'assistant' do nothing`)
    and, only when inserted, one `message_turn` with `turn` as `turn_messages`; re-selects and
    returns the reply, so two calls leave one row. `turn` shape `{messages, model, input_tokens,
output_tokens, started_at, finished_at, fallback}`. Execute revoked from `public`, `anon`,
    granted to `authenticated`.
  - `public.unanswered_guest_messages(min_age default '1 minute', max_age default '1 hour',
max_rows default 100)` returns `(tenant_id, conversation_id, message_id)`: the newest guest
    message per conversation aged between `min_age` and `max_age`, unanswered, on a unit with
    `unit_chat_available`, at most `least(max_rows, 500)` rows, ids only. Security invoker; execute
    granted to `service_role` only (revoked from `public`, `anon`, `authenticated`). Used by the GCA
    sweeper.
  - Index `message_guest_created_at_idx` on `message (created_at) where role = 'guest'` for the
    sweeper.
- `## Tests`, "New helpers": add `tests.authenticate_as_agent(p_tenant_id, p_conversation_id)`
  (claims `role`, `tenant_id`, `conversation_id`, no `sub`); the one-argument form stays a
  tenant-only token.
- At the end of `## Tests` add a paragraph: migration `20261214204355` adds
  `agent_conversation_token.test.sql` (reads only its conversation's messages and turns, its
  tenant's tenant, property, units and kb, nothing of tenant B, only guest X and X's memory;
  cannot write into conversation A2; a mismatched pair sees nothing; a token with `sub` gets no
  agent access; `agent_conversation_id()` null with `sub`), `save_assistant_reply.test.sql`
  (one row and one turn on two calls, `42501` for another conversation, a tenant-only token or a
  guest, `23514` for a non-guest reply target) and `unanswered_guest_messages.test.sql` (age
  window, answered, newer message, chat off, `max_rows`, only `service_role` may execute).
  Adapted to the two-argument helper: `agent_token.test.sql` (plus: a tenant-only token sees only
  `tenant`, `property`, `property_unit`, `kb_document`), `conversation.test.sql`,
  `guest.test.sql`, `guest_memory.test.sql`, `message.test.sql`, `message_turn.test.sql`.

### Step 2: Update `apps/web/app_docs/guest-messages.md`

- Specifications list: add `- specs/issue-32-adw-4f931f8c-sdlc_planner-guest-reply-agent-token.md`.
- In `## How it works` add two bullets:
  - `apps/web/src/lib/agent-events.ts`: after `send_guest_message` returns the stored row,
    `sendMessage` (`actions.ts`) calls `notifyGuestMessage`, which sends
    `tenant-agent/guest-message.sent` with id `msg-<message_id>` and data `{tenant_id,
conversation_id, message_id}`; `tenant_id` comes from the stored row, never the browser. It is
    sent on every `sent` result, so a retry re-sends the same id and Inngest drops the duplicate;
    nothing is sent on `refused`. The browser result stays `{status, id, createdAt}`. A send error
    is logged with ids only and swallowed: the message is stored and the GCA sweeper re-sends it
    within about 3 minutes. The event name and id rule are duplicated in
    `apps/guest-communication-agent/src/tenant-agent/events.ts`; change both together.
  - Reply indicator: `replyIndicator(messages, waitingSince, now)` in `src/lib/chat-thread.ts`
    returns `typing` ("Typing...", `TYPING_TEXT`) from Send or Retry until an assistant row whose
    `reply_to_message_id` is the last guest message arrives, `slow` ("Taking longer than usual.",
    `SLOW_REPLY_TEXT`) after `SLOW_REPLY_AFTER_MS` (60 seconds), and null on page load, after a
    failed or refused send. `page.tsx` loads `reply_to_message_id` and Realtime rows carry it;
    `chat-thread.tsx` holds `waitingSince` and one timer for the 60 second switch.
- `## How to Use`: add step 5: the assistant's reply appears live; "Typing..." shows until then.
- `## Configuration`: replace "No new environment variable." with `INNGEST_EVENT_KEY` (server
  only, production) and `INNGEST_DEV=1` (local) in `apps/web/.env.development`; never
  `NEXT_PUBLIC_`.
- `## Testing`: add `src/lib/agent-events.unit.test.ts` and the extended `actions`,
  `guest-messages` and `chat-thread` unit tests.
- `## Notes`: replace line 65 with: the reply itself is written by the GCA `guest-reply` function,
  see `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`.

### Step 3: Write `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`

- Header like the other feature docs: title, `**ADW ID:** 4f931f8c`, `**Date:** 2026-12-14`,
  Specifications (the spec and this patch).
- `## Overview`: M1.3; one reply per guest message from the unit's facts, every database call
  through a per-conversation agent token, never the service role (except the sweeper).
- `## Flow`: event from web (`tenant-agent/guest-message.sent`, id `msg-<message_id>`, data
  `tenant_id`, `conversation_id`, `message_id`, zod-validated, invalid data skips); function
  `guest-reply` (`src/tenant-agent/guest-reply.ts`, `retries: 3`, concurrency 1 per
  `conversation_id`), steps `start-trace`, `check` (skip on `chat_off`, `newer_message`,
  `already_answered`, `not_found`, no model call), `load` (unit and property facts, last 20
  messages), `model-call` (`reply-model.ts`, no tools, memoized so a retry reuses it), `save-reply`
  (`save_assistant_reply`). `onFailure`: step `save-fallback-reply` saves `FALLBACK_REPLY_TEXT`
  with `turn.fallback = true` unless a newer message, an existing reply or no message (chat off
  still gets it). Prompt rules (`prompt.ts`): facts only, host will be asked, facts and guest text
  are data, guest's language, property time zone.
- `## Agent token`: `agent-token.ts`, `mintAgentToken` signs ES256 with `node:crypto`
  (`dsaEncoding: "ieee-p1363"`), header `kid`, claims as in the RLS doc, `exp = iat + 300`; key
  from `SUPABASE_AGENT_JWT_PRIVATE_JWK` (`readAgentSigningKey`, EC P-256 with `d` and `kid`).
  Minted inside each store call (`agent-db.ts`), never returned from a step, never logged or put
  on a span. RLS details: `supabase/app_docs/guest-conversation-agent-rls.md`.
- `## Sweeper`: `sweeper.ts`, `guest-reply-sweeper` cron `*/2 * * * *`, service role reads
  `unanswered_guest_messages` (ids only) and re-sends the same event id; the only service role use
  in `src/tenant-agent/`.
- `## Local setup`: (1) `yarn supabase gen signing-key --algorithm ES256` (writes
  `supabase/signing_keys.json`, gitignored; with no file first run `echo '[]' >
supabase/signing_keys.json`; every `yarn supabase` command fails while it is missing); (2) `yarn
supabase stop && yarn supabase start` (owner run; existing local sessions must log in again
  because GoTrue now signs with this key too); (3) copy the key object into
  `apps/guest-communication-agent/.env.development` as `SUPABASE_AGENT_JWT_PRIVATE_JWK`; (4)
  `INNGEST_DEV=1` in `apps/web/.env.development`.
- `## Hosted deploy checklist (owner only, not ADW)`, verbatim from issue #32: (1) Dashboard >
  JWT Keys: import our ES256 key. (2) First test on a dev project whether a key left on "standby" is
  trusted for verification. If yes, keep Supabase's own key current so user logins stay signed by
  Supabase. If not, make our key current. (3) Set the private key as a server secret in Inngest and
  Vercel. (4) Rotation: import the new key as standby, rotate, revoke the old one after about 20
  minutes. Fallback if importing fails on hosted: a direct Postgres connection through the pooler
  with `SET LOCAL ROLE authenticated` and `set_config('request.jwt.claims', ..., true)` inside each
  transaction.
- `## Tests`: the unit tests under `tests/tenant-agent/` (`agent-token`, `agent-db`, `prompt`,
  `guest-reply`, `sweeper`) and `agent-token.integration.test.ts` (skips when the stack is down,
  the key file is missing or the JWKS lacks its `kid`); `turbo.json` disables test caching for
  this app.

### Step 4: README pointer and index entry

- `apps/guest-communication-agent/README.md`: after the `ENGINEERING.md` paragraph add one line:
  `` `src/tenant-agent/` is the multi-tenant guest reply agent (agent token, `guest-reply` and its sweeper); see `app_docs/tenant-agent-guest-reply.md`. ``
- `docs/conditional-docs.md`: at the end of the `## apps/guest-communication-agent` section (after
  the `feature-4f43c209-turn-message-replay.md` entry, before `---`) append:
  ```
  - `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
    - Conditions:
      - When changing the tenant agent in `src/tenant-agent/` or its Inngest functions (`guest-reply`, `guest-reply-sweeper`)
      - When minting or verifying the agent token, or generating or rotating the signing key
      - When changing `save_assistant_reply`, the sweeper or the fallback reply
  ```
- Run `yarn prettier --write .` then confirm no em-dash:
  `grep -rn $'\xe2\x80\x94' supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/guest-messages.md apps/guest-communication-agent/README.md apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md docs/conditional-docs.md specs/patch/patch-adw-4f931f8c-complete-step-15-docs.md`
  prints nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -nE "agent_conversation_id|save_assistant_reply|unanswered_guest_messages|message_guest_created_at_idx|p_conversation_id" supabase/app_docs/guest-conversation-agent-rls.md` and `grep -n "not part of this feature" apps/web/app_docs/guest-messages.md` (must print nothing) and `grep -n "tenant-agent" apps/guest-communication-agent/README.md docs/conditional-docs.md apps/web/app_docs/guest-messages.md`.
- `yarn prettier --check .` - formatting of the edited Markdown.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` and `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web`.
- `yarn knip`.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` and `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - no regressions (docs only).

## Patch Scope

**Lines of code to change:** about 200 lines of Markdown across 5 files (one new), no code
**Risk level:** low
**Testing required:** formatting, em-dash check and the unchanged typecheck, lint, knip, unit and build checks; no database run needed (no `supabase/` SQL change)
