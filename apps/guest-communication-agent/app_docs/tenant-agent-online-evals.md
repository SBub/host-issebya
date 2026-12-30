# Online evals of the tenant guest agent

**Date:** 2026-12-30 (moved to PostHog AI observability). Before that, issue #93 and its follow-ups
(`specs/issue-93-*`, `issue-106-*`, `issue-126-*`, `issue-146-*`) built our own pipeline.

## Overview

Online evals now run in PostHog, on the LLM traces the agent sends for every guest reply. The
evaluations (LLM judges and code checks) are set up in PostHog AI observability and score the
traces there. This is platform quality monitoring: the host never sees it.

Our own pipeline is gone: the `online-eval-sampler` cron, the `online-eval-score` function, the
`ONLINE_EVAL_*` settings and `eval:online-report`. There was no side-by-side period. The
`eval_score` table and the SQL functions of that pipeline were dropped afterwards (see "Dropped
from the database").

Guest messages and assistant replies are sent to PostHog (EU). The privacy page of the web app
(`apps/web/src/app/privacy/page.tsx`) says so.

## When events are sent

`src/tenant-agent/guest-reply.ts` builds the events (`src/tenant-agent/reply-traces.ts`) and sends
them through a trace sink (`src/analytics/ai-capture.ts`, posthog-node `captureAiImmediate`):

- Each reply model call: one `$ai_generation`, sent inside its model-call step, also when the call
  fails (with `$ai_is_error`), and then the error is thrown again so the step retries.
- At the end of the turn, inside `save-reply` and after the reply is saved: one `$ai_span` per tool
  call, then one `$ai_span` named `turn_outcome`.
- When every retry failed, `onFailure` saves the fallback reply and sends one `turn_outcome` with
  `outcome: "fallback"` inside `save-fallback-reply`. It is a fresh run, but the trace id is the
  guest message id, so it joins the same trace.
- The limit reply (monthly allowance reached) and skipped messages send nothing: no model call ran.
- Embedding calls are not captured.

## Never blocks a reply, never sends twice

- No key, no capture: the sink reads `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST`, the
  same as `booking_paid`. Staging and previews keep the key empty, so they send nothing.
- A send never throws. It gives up after 3 seconds (2 second request timeout, one retry), logs
  `[ai-capture] LLM trace events were not sent` with the event names and the error name only, and
  the step goes on.
- Each send awaits the upload and the client's shutdown before the step returns, because the
  serverless function can freeze right after.
- A memoized step never runs again, so a replay sends nothing. Every event has a deterministic uuid
  (UUIDv5 of the run id, the step id and, for generations, the Inngest attempt) and a timestamp
  from memoized values, so a resent event has the same id and PostHog keeps one copy. A failed
  attempt and its retry are two different paid calls, so they are two events.
- The turn outcome and the tool spans are sent after the save, so the guest never waits for them.
  A model call waits for its own generation event, normally a few hundred milliseconds, at most 3
  seconds when PostHog is slow.

## The trace shape

One trace per guest message. Every event has these properties:

| property                                     | value                                                       |
| -------------------------------------------- | ----------------------------------------------------------- |
| `$ai_trace_id`                               | the guest message id                                        |
| `$ai_session_id`                             | the conversation id                                         |
| `$ai_prompt_name`, `$ai_prompt_version`      | the `guest-reply-agent` prompt version the run used         |
| `tenant_id`, `conversation_id`, `message_id` | ids of the turn                                             |
| `unit_id`                                    | the conversation's unit (null in the fallback)              |
| `run_id`                                     | the Inngest run id                                          |
| `environment`                                | `production`, `preview` or `development`, from `VERCEL_ENV` |
| `$process_person_profile`                    | `false`; the distinct id is the conversation id             |

`$ai_generation`, one per paid reply model call:

| property                                | value                                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$ai_span_id`                           | the event uuid (run, step, attempt)                                                                                                                     |
| `$ai_span_name`, `step_id`              | the step id, for example `model-call-0`, `model-call-0-length`, `model-call-guard`                                                                      |
| `$ai_parent_id`                         | the trace id                                                                                                                                            |
| `$ai_model`, `$ai_provider`             | the model, `openrouter`                                                                                                                                 |
| `$ai_input`                             | the full system message (with `<facts>`), then the conversation and the turn so far, in the OpenAI shape (see below)                                    |
| `$ai_output_choices`                    | one assistant message: the text and the tool calls, or the `send_reply` call (reply and availability claims) when the model answered; empty on an error |
| `$ai_tools`                             | the five tool definitions with their JSON schemas                                                                                                       |
| `$ai_input_tokens`, `$ai_output_tokens` | from the response (from the `PaidCallError` on a paid failure)                                                                                          |
| `$ai_total_cost_usd`                    | OpenRouter's cost                                                                                                                                       |
| `$ai_latency`                           | seconds                                                                                                                                                 |
| `$ai_http_status`                       | 200, or the provider's status on an error                                                                                                               |
| `$ai_is_error`, `$ai_error`             | a failed call                                                                                                                                           |
| `reply_call`                            | true for a call whose output is the reply draft: no data tool call, and not a cut reply that is called again                                            |
| `guard_regeneration`                    | true for the availability guard's regeneration, the draft that replaces the earlier reply call                                                          |
| `attempt`, `tool_choice`, `truncated`   | the Inngest attempt, `any` or `reply`, whether the output limit cut it                                                                                  |
| `booking_links`                         | `BOOKINGS_ENABLED` was on, so the system prompt had the booking link rule (the dataset items' `context.bookingLinks`)                                   |

The messages use the OpenAI shape: an assistant message has `tool_calls: [{ id, type: "function",
function: { name, arguments } }]`, and a tool result is `{ role: "tool", tool_call_id, name,
content }` with the text the model got. The availability guard's own `check_availability` calls
and its reminder (a system message) are in the input of the regeneration.

The conversation part of `$ai_input` (everything after the system message, up to the guest
message) is also the `input.messages` of the eval dataset items, and
`evals/tenant-agent/trace-item.ts` turns a trace into an item (`tenant-agent-offline-evals.md`, "The
item shape").

`$ai_span`, one per tool call: `$ai_span_name` is the tool name, `$ai_parent_id` the generation
that asked for it (the trace for the guard's checks, `guard: true`), `$ai_input_state` the tool
input and `$ai_output_state` the text the model got back.

`$ai_span` `turn_outcome`, one per turn:

| property                                                            | value                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `$ai_parent_id`                                                     | the trace id                                                                                                 |
| `$ai_input_state`, `$ai_input`                                      | the guest message (null in the fallback)                                                                     |
| `$ai_output_state`, `$ai_output`                                    | `{ reply, outcome, escalated, held_reason }`; `reply` is the text saved, the holding text when held          |
| `outcome`                                                           | `sent`, `held` (availability guard, invalid reply), `withheld` (secret check, host-only entry) or `fallback` |
| `held_reason`                                                       | `availability_guard`, `invalid_reply`, `secret_check`, `private_entry` or null                               |
| `escalated`                                                         | an `unanswered_question` exists for the guest message after the turn                                         |
| `fallback`, `$ai_is_error`                                          | true only for the fallback                                                                                   |
| `reply_id`, `rounds`, `tool_calls`, `total_cost_usd`, `$ai_latency` | the saved reply, model calls, tool calls, cost and time of the turn                                          |

## What stays

- `src/judges/*` and the judge prompts in PostHog (`judge-groundedness`, `judge-escalation`). The
  offline suite uses the groundedness judge (`tenant-agent-offline-evals.md`); the escalation judge
  has no caller now and is kept for later.
- The `eval_judge` purpose of `llm_call`, which the offline judge calls use.
- Consent and candidates: when a host answers an escalated question on a tenant that has consented,
  a trigger stores one `eval_candidate` (redacted). `yarn workspace guest-communication-agent
eval:consent --tenant <uuid> --on|--off` sets `tenant.eval_consent` (revoking deletes the
  candidates), and `eval:export-candidates [--tenant <uuid>] [--since <YYYY-MM-DD>] [--out <path>]`
  writes them as draft cases for a human to rewrite into a PostHog case dataset (`golden-guest-reply-agent`, `safety-guest-reply-agent` or `capability-guest-reply-agent`).
  The export is never uploaded. Code: `src/online-evals/candidates.ts`, `candidate-export.ts`,
  `evals/online/`.
- The table `eval_candidate`, its answer trigger, `tenant.eval_consent` and
  `public.set_eval_consent`.

## Dropped from the database

`supabase/migrations/20261230174638_drop_eval_score.sql` (owner decision 2026-12-30) drops
`public.eval_score` (its rows, indexes, policy, grants and triggers), `public.eval_reply_candidates`,
`public.eval_budget_today`, `public.eval_online_report`, `private.eval_sample_bucket` and
`private.eval_score_before_insert`. `supabase/tests/eval_score_dropped.test.sql` checks they are
gone and that the consent flow and the `eval_judge` purpose of `llm_call` stay. Left in place for a
later cleanup: the indexes `llm_call_eval_judge_started_at_idx` and
`message_assistant_created_at_idx` and the constraint `llm_call_tenant_id_id_key`.

Release window: v0.3.0 still runs the hourly `online-eval-sampler`, and the release applies the
migration a few minutes before the new agent build is live. A sampler run in that window, or after
a rollback to v0.3.0, fails on the missing function and only logs an Inngest error. The CI job
`old-code-new-schema` fails for this release: two pgTAP files of v0.3.0 abort on the missing
objects and its online-evals integration test reads `eval_score`. Only the `rls_enabled` line
`table eval_score exists` is a schema-shape check, listed in
`supabase/tests/n1-known-schema-checks.txt`.

## Tests

- `tests/analytics/ai-capture.unit.test.ts`: no key sends nothing, each event keeps its uuid and
  time, a failed or hanging upload is logged and never thrown.
- `tests/tenant-agent/guest-reply.unit.test.ts` (`guest reply traces`): event names and order, the
  trace and session ids, the OpenAI message shape, the same ids on a rerun and new ids on a new
  attempt, nothing resent for memoized steps, the hold and fallback outcomes, and a PostHog failure
  that does not fail the reply.
- `tests/online-evals/eval-candidates.integration.test.ts`: the candidate export follows consent.
- `tests/online-evals/judges.unit.test.ts`, `judge-call.unit.test.ts`: the kept judges.
