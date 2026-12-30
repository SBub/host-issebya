# Online evals of the tenant guest agent

**ADW ID:** 8e75e326
**Date:** 2026-12-16
**Specification:**
[`specs/issue-93-adw-8e75e326-sdlc_planner-online-evals-sample-replies.md`](../../../specs/issue-93-adw-8e75e326-sdlc_planner-online-evals-sample-replies.md)
[`specs/issue-106-adw-f903a321-sdlc_planner-online-eval-cost-consent-index-fixes.md`](../../../specs/issue-106-adw-f903a321-sdlc_planner-online-eval-cost-consent-index-fixes.md)
[`specs/issue-126-adw-55c6425d-sdlc_planner-fix-online-eval-consent-follow-ups.md`](../../../specs/issue-126-adw-55c6425d-sdlc_planner-fix-online-eval-consent-follow-ups.md)
[`specs/issue-146-adw-e0dc9bdb-sdlc_planner-online-eval-follow-ups.md`](../../../specs/issue-146-adw-e0dc9bdb-sdlc_planner-online-eval-follow-ups.md)

## Overview

Issue #93, `docs/design/multi-tenant.md` D10 "Online". An hourly Inngest cron
(`online-eval-sampler`, `40 * * * *`, `src/online-evals/sampler.ts`) picks a sample of real
guest replies per tenant and sends one event per reply and judge. `src/online-evals/score-reply.ts`
scores each one with an LLM judge and stores the result in `eval_score`. This is platform quality
monitoring: the host never sees it.

## What is sampled

`src/online-evals/sample.ts`. A reply is in the sample when
`hash(message_id) mod 100 < ONLINE_EVAL_SAMPLE_PERCENT`. The hash is deterministic, so a reply is
always in or always out, and a rerun picks the same replies.

- The reply must be 10 minutes to 48 hours old.
- It must have no `eval_score` for the current judge version.
- Fallback replies and replies with no guest message are skipped.
- Turns without a stored `messages` array (rows copied from the single-tenant schema) are skipped.

## The two judges

The judges live in `src/judges/`:

- groundedness (`groundedness.ts`): the #61 prompt, which the offline suite also uses
  (`tenant-agent-offline-evals.md`).
- escalation (`escalation.ts`): whether the reply should have answered or escalated.

Each judge version is the first 12 hex characters of a sha256 of its prompt text and the judge
model (`judgeVersion(prompt, model)` in `src/judges/version.ts`, `currentJudgeVersions(model)` in
`src/online-evals/versions.ts`). Editing a prompt or changing `ONLINE_EVAL_JUDGE_MODEL` makes a new
version. A new version scores the same replies again (UNIQUE `message_id, judge, judge_version`),
and the report counts only the current versions, those of the configured model.

The sampler checks each judge separately (`judgesWithoutScores` in `src/online-evals/eval-db.ts`).
A judge with no `eval_score` at its current version (a prompt edit, a judge model change) makes the
next sampler run re-judge the replies of the last 48 hours that are in the sample, for that judge
only, within the tenant and USD caps, once. A judge whose version did not change is not re-run. The
sampler then logs, naming only the changed judges:
`[online-evals] no eval_score for the current judge versions (<judge>=<version>, ...): this run re-judges the last 48 hours of replies for these judges, within the caps`.
The check uses the index `eval_score_judge_judge_version_idx` (`eval_score (judge, judge_version)`),
so it stays cheap as `eval_score` grows.

Event id: `eval-<message_id>-<judge>-<judge_version>`, so a resent event is deduplicated. The
scorer runs at most 2 judge runs per tenant at a time.

## Caps and how they show in the logs

- Per-tenant daily cap: `ONLINE_EVAL_TENANT_DAILY_CAP`, default 30 replies per UTC day.
- Global daily USD cap: `ONLINE_EVAL_DAILY_USD_CAP`, default 1.00, the sum of the `eval_judge`
  `llm_call` cost of the UTC day.

A paid judge response that fails to parse still records its tokens and cost on the error
`llm_call` row, so retries count toward the USD cap. The budget query `eval_budget_today` uses the
partial index `llm_call_eval_judge_started_at_idx` (`llm_call (started_at)` where purpose is
`eval_judge`).

A reached cap never fails the run. It logs a warning with ids and counts only:

- `[online-evals] tenant daily cap (30) reached for <tenant ids>` (sampler)
- `[online-evals] daily USD cap (1) reached, spent <usd>` (sampler)
- `[online-evals] daily USD cap reached (<spent> of <cap>), not scoring <message_id>` (scorer,
  which checks again before each call)

The sampler's re-judge note and its two cap warnings (tenant daily cap, daily USD cap) are written
inside memoized Inngest steps (`has-current-scores` and `plan`), so each prints once per run, not
once per step replay. The scorer's warning is per message.

## Data flow and isolation

- The service role reads only ids and counts (sampling, budget, report) and does every write
  (`eval_score`, `llm_call`).
- The judge reads the content (guest message, search results from
  `message_turn.turn_messages.messages`, reply, unit facts) only through the reply's own
  conversation agent token, so RLS limits it to that conversation.
- Judge calls write `llm_call` rows with purpose `eval_judge`. They never create a `usage_event`,
  so the tenant is never charged, and `admin:usage` leaves them out.
- `eval_score` and `eval_candidate`: members can read them, only the service role writes, and
  `tenant_id` cannot be changed.

## Reading the report

```sh
yarn workspace guest-communication-agent eval:online-report [--days <1-90>]
```

`--days` defaults to 7. For each tenant it prints the replies scored, the groundedness pass rate
(`unsure` is shown on its own and left out of the rate), escalation precision and recall, and the
judge cost. Tenants below `ONLINE_EVAL_REPORT_MIN_GROUNDEDNESS` (default 80 percent) with at least
`ONLINE_EVAL_REPORT_MIN_SCORED` (default 10) scored replies come first.

How escalation is counted: the judge's verdict on whether the reply should have escalated is the
truth.

- tp: escalated and the judge agrees.
- fp: escalated but the reply should have answered.
- fn: answered but the reply should have escalated.

## Consent and candidates

`tenant.eval_consent` defaults to false; members cannot update it. Set it with:

```sh
yarn workspace guest-communication-agent eval:consent --tenant <uuid> --on|--off
```

`eval:consent` calls `public.set_eval_consent` (service role only). `--off` turns consent off and
deletes all the tenant's `eval_candidate` rows in one transaction. Turning consent off by any path,
`set_eval_consent` or a plain `update public.tenant set eval_consent = false`, deletes them through
the `tenant_eval_consent_off` trigger. The answer trigger reads the consent with `FOR SHARE`, so a
host answer that races a revoke serializes with it on the tenant row: no candidate survives a
committed revoke. `public.set_eval_consent` locks the tenant row `FOR NO KEY UPDATE`. That still
conflicts with the answer trigger's `FOR SHARE`, so a host answer and a revoke serialize, but it
does not conflict with the `FOR KEY SHARE` lock that foreign key checks take, so inserts that
reference the tenant (messages, `llm_call`, other tenant rows) are not blocked while consent
changes.

When a host answers an escalated question on a tenant that has consented, a trigger stores one
`eval_candidate` per question (UNIQUE `unanswered_question_id`). The question, the guest message
and the answer pass through `private.redact_contact_details`, which replaces email addresses with
`[email]` and phone numbers with `[phone]`. The texts are cut to 2000, 8000 and 8000 characters.

```sh
yarn workspace guest-communication-agent eval:export-candidates [--tenant <uuid>] \
  [--since <YYYY-MM-DD>] [--out <path>]
```

It writes the candidates as fixture JSON for a human to review. Nothing is added to the suite
automatically, and the export is never uploaded to PostHog: a person rewrites a candidate as a
synthetic case and adds it to the dataset `guest-reply-agent-offline-evals` by hand (see
`tenant-agent-offline-evals.md`). The export only returns candidates of tenants whose consent is on now; a tenant
that revoked consent exports nothing.

## Configuration

`src/online-evals/config.ts`. An invalid value logs a warning and uses the default.

| variable                              | default                                       |
| ------------------------------------- | --------------------------------------------- |
| `ONLINE_EVAL_SAMPLE_PERCENT`          | 20                                            |
| `ONLINE_EVAL_TENANT_DAILY_CAP`        | 30                                            |
| `ONLINE_EVAL_DAILY_USD_CAP`           | 1                                             |
| `ONLINE_EVAL_JUDGE_MODEL`             | `DEFAULT_JUDGE_MODEL` (`openai/gpt-4.1-mini`) |
| `ONLINE_EVAL_EST_COST_PER_JUDGE_USD`  | 0.001                                         |
| `ONLINE_EVAL_REPORT_MIN_GROUNDEDNESS` | 80                                            |
| `ONLINE_EVAL_REPORT_MIN_SCORED`       | 10                                            |

The CLIs need `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. They are operator tools: never run
them against a hosted project from an ADW run.

## Cost per day at the defaults

This is an estimate, not a measured number. About USD 0.001 per judge call, times 2 judges per
reply, times 30 replies per tenant per day, is about USD 0.06 per tenant per day. The global cap
means the total never goes above USD 1.00 per day. That is about 16 tenants at the full
per-tenant cap. After that, the cap stops scoring for the rest of the UTC day.

## Tests

- `tests/online-evals/*.unit.test.ts`: sample stability, caps, fallback skips, a second run scores
  nothing new.
- `tests/online-evals/judge-call.unit.test.ts`: a paid response that fails to parse still records
  tokens and cost on the error `llm_call` row.
- `tests/online-evals/online-evals-smoke.unit.test.ts`: the whole path with no network.
- `tests/online-evals/online-evals.integration.test.ts`: against the local stack.
- pgTAP: `supabase/tests/eval_score.test.sql`, `eval_candidate.test.sql`,
  `eval_reply_candidates.test.sql`, `set_eval_consent.test.sql` (revoking consent, by the function
  or a plain update, deletes the candidates, only the service role may call the function) and
  `eval_consent_concurrent.test.sql` (an answer racing a revoke, in both orders, leaves no
  candidate).
