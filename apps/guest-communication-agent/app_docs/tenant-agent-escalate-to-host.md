# The tenant agent hands unanswered questions to the host

**ADW ID:** 2e8527d0
**Date:** 2026-12-15
**Specifications:**

- `specs/issue-51-adw-2e8527d0-sdlc_planner-unanswered-questions-host-inbox.md`
- `specs/patch/patch-adw-2e8527d0-complete-step-24-docs.md`
- `specs/issue-58-adw-527cccb0-sdlc_planner-m2-1-review-follow-ups.md`

## Overview

D9, M2.1. When neither the unit facts nor `search_knowledge_base` answer a guest's question, the
agent calls `escalate_to_host` and, in the same turn, tells the guest the host will reply in this
chat. Nothing waits for the host and no email is sent (that is M2.2). The host answers from the
inbox in `apps/web`. See `tenant-agent-guest-reply.md` for the run itself and
`supabase/app_docs/unanswered-question-inbox.md` for the table and functions.

## Tool

`src/tenant-agent/escalate-tool.ts`:

- `ESCALATE_TO_HOST` (`"escalate_to_host"`), input `{ question }` (trimmed, 1 to 1000
  characters).
- `escalateToHostTool` has no `execute`; it is registered next to the search tool in
  `reply-model.ts`, and the guest-reply loop runs each call in its own step.
- The model chooses only the question text. The guest message id is the run's `data.message_id`,
  never a value from the model.
- Results sent back to the model: `ESCALATED_TEXT`, `INVALID_QUESTION_TEXT` (bad input, no store
  call) and `ALREADY_ESCALATED_TEXT` (see the per-turn guard).

## Tier and idempotency

`runEscalateToHost` is one `steppedSpan` named `gen_ai.tool.escalate_to_host` with step id
`tool-<round>-<index>` (tier one of the tool tiers in `AGENTS.md`). The step memo makes a retried
run reuse the result. Behind it, `AgentStore.escalate` (`agent-db.ts`) calls the RPC
`record_unanswered_question` with a freshly minted conversation token; the UNIQUE `message_id`
makes a repeat return the same row, and no row throws. The span carries
`gca.unanswered_question_id`.

## Holding fallback

If every retry of the run fails after the question was escalated, the fallback reply must not
contradict the escalation. `handleGuestReplyFailure` asks `AgentStore.isEscalated(message_id)` and
saves `HOLDING_REPLY_TEXT` instead of `FALLBACK_REPLY_TEXT` (issue #58). Details:
`tenant-agent-guest-reply.md`.

## Per-turn guard

`runTool` in `guest-reply.ts` keeps an `escalated` flag for the turn. Only a successful escalation
(the tool returned `ESCALATED_TEXT`) sets it; an invalid input (`INVALID_QUESTION_TEXT`) does not,
so the model's corrected call still escalates. A later `escalate_to_host` call in the same turn
returns `ALREADY_ESCALATED_TEXT` with no step and no database call.

## Prompt rule

`prompt.ts` now says: "If neither the facts nor the search results answer the question, call
escalate_to_host once with the guest's question, then tell the guest the host will reply here.
Never invent an answer."

The host's answer reaches the next turn through `toModelMessages`: a `host` row becomes an
assistant message `Host: ...`. A host message never triggers an agent run.

## Tests

- `tests/tenant-agent/escalate-tool.unit.test.ts`: records the question for the run's guest
  message, ignores a model-sent message id, refuses invalid input without a store call, runs in
  its own step and is not repeated on replay.
- `tests/tenant-agent/guest-reply.unit.test.ts`: search then escalate then the holding reply, two
  calls in one turn escalate once, a retried save does not escalate again, an invalid first call
  then a corrected one escalates once (also on replay).
- `tests/tenant-agent/prompt.unit.test.ts`: the escalation rule.
- `tests/tenant-agent/agent-db.unit.test.ts`: `AgentStore.escalate` and `AgentStore.isEscalated`.
- `tests/tenant-agent/escalate.integration.test.ts`: one question per guest message and only for
  its own conversation; a concurrent double submit of the same answer returns `answered` twice
  with one host message.
- `escalate.integration.test.ts` and `kb-search.integration.test.ts` each own a fixture tenant
  through `tests/tenant-agent/fixture-tenant.ts`: the service role of the local stack creates a
  pro tenant, its owner and the membership; the owner's session inserts the property and the chat
  unit; afterwards everything is deleted by cascade, so a run leaves the database as it found it.
  The code under test still uses the anon key, agent tokens or a user session. Both skip when the
  local stack is down.
