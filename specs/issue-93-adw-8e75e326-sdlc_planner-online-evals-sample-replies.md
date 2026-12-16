# Feature: M2.6 Online evals, score a sample of real replies per tenant

## Metadata

issue_number: `93`
adw_id: `8e75e326`
issue_json: `{"number":93,"title":"M2.6 Online evals: score a sample of real replies per tenant","body":"Blocked by #61 (reuses its judge prompt, scorers and case format). See the issue on GitHub for the full body: data (eval_score), sampling job (Inngest), judges, report, host answers as candidate test cases, docs."}`

## Feature Description

The offline eval suite (#61, `apps/guest-communication-agent/evals/tenant-agent/`) checks six fixture
tenants before a change ships. Real tenants have knowledge bases nobody wrote goldens for, so a
regression can hit one real tenant (an invented door code, a question that should have gone to the
host) without any fixture noticing. This feature adds the "Online" half of
`docs/design/multi-tenant.md` D10:

1. A new table `eval_score` holds one LLM judge verdict per (assistant reply, judge, judge version).
2. An hourly Inngest cron picks a **deterministic hash sample** (default 20 percent) of the assistant
   replies sent 10 minutes to 48 hours ago that have no score for the current judge version, skips
   fallback replies (limit reply, apology, holding reply) and replies without a guest message,
   applies a per-tenant daily cap (default 30 replies) and a global daily USD cap, and fans out one
   event per (reply, judge) with event id `eval-<message_id>-<judge>-<judge_version>`. A scoring
   function (per-tenant concurrency 2) reads that one conversation with the conversation agent
   token, runs the judge, records the model call in `llm_call` with purpose `eval_judge` (never a
   `usage_event`, so never the tenant's quota) and inserts the verdict with `ON CONFLICT DO NOTHING`.
3. Two judges: `groundedness` (the #61 judge prompt, moved, not copied) and a new `escalation` judge
   (should the agent have escalated, and did it).
4. `yarn workspace guest-communication-agent eval:online-report --days 7` prints per tenant: replies
   scored, groundedness pass rate, escalation precision and recall, judge cost; tenants under the
   threshold (default 80 percent groundedness over at least 10 scored replies) first.
5. When a host answers an escalated question and the tenant opted in (`tenant.eval_consent`, default
   false), a database trigger stores one anonymised candidate case in `eval_candidate` (UNIQUE
   `unanswered_question_id`). `eval:export-candidates` writes them as fixture JSON for a human to
   review; nothing is added to the offline suite automatically.

Scoring always runs after the reply was sent, never inline: the guest reply path is not touched.

## User Story

As the platform operator
I want a judge to score a stable sample of every tenant's real agent replies after they were sent
So that I see when one tenant's agent invents answers or fails to escalate, at a known daily cost,
without slowing down or charging any guest reply

## Problem Statement

The offline suite only proves the agent on fixture data. Real tenants have their own knowledge bases,
languages and question mixes; nothing measures how the agent behaves for them. Without a per-tenant
signal, a tenant whose knowledge base leads the model to invent facts (or to answer instead of
escalating) stays invisible until a guest complains. Scoring must not delay replies, must not cost
the tenant anything, must not read another tenant's data, must stay inside a small daily budget, and
must be idempotent: Inngest retries, overlapping cron runs and reruns must never score (and pay for)
the same reply twice with the same judge.

## Solution Statement

- **Database (one new migration):** `tenant.eval_consent`; `eval_score` and `eval_candidate` with
  composite tenant foreign keys, RLS (members read, only the service role writes), the two UNIQUEs
  from the issue, tenant_id immutability triggers; `llm_call.purpose` gains `eval_judge`;
  `llm_call` gains UNIQUE (`tenant_id`, `id`) as the target of `eval_score.llm_call_id`; service-role
  only functions that return ids and counts only (`eval_reply_candidates`, `eval_budget_today`,
  `eval_online_report`); `private.eval_sample_bucket(uuid)` (the deterministic hash);
  `private.redact_contact_details(text)`; an AFTER UPDATE trigger on `unanswered_question` that
  writes the candidate when the status goes from `open` to `answered` and the tenant consented.
- **Shared judge code (reuse, not copy):** move the #61 judge (prompt, call, verdict schema) and the
  pure helpers the online path needs (`factsBlock`, `searchResultsIn`, `percent`, escalation
  precision and recall) from `evals/tenant-agent/` into `src/judges/`, and point the offline suite at
  the moved code. The online escalation judge is added next to it. The judge version is a short hash
  of each prompt's text, computed in the prompt file, so any prompt edit is a new version and a new
  version scores again.
- **Inngest:** `online-eval-sampler` (cron, hourly) plans the sample with pure, unit-tested code
  (`src/online-evals/sample.ts`) and sends events; `online-eval-score` scores one (reply, judge).
  Content is read only through the conversation agent token of that reply's conversation
  (the same isolation the reply itself had); the service role writes `eval_score` and the
  `eval_judge` `llm_call` row, and reads only ids, counts and sums.
- **Search results:** they are already kept. `save_assistant_reply` stores the whole `ReplyTurn`
  in `message_turn.turn_messages`, whose `messages` hold every `tool` message with the
  `search_knowledge_base` result text (`formatSearchResults`). No change to the reply path is
  needed; a turn whose record has no `messages` array (old rows) is not a candidate.
- **CLIs (agent workspace, `evals/online/`):** `eval:online-report`, `eval:export-candidates` and
  `eval:consent` (the admin script that sets `tenant.eval_consent`), reading `SUPABASE_URL` and
  `SUPABASE_SERVICE_ROLE_KEY` from the app's env like the rest of the agent.
- **Platform cost:** `apps/web/scripts/admin-usage.ts` stops counting `eval_judge` rows in a
  tenant's cost and margin.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repository conventions (yarn only, conventional commits, four-file docs).
- `.adw/project.md` - the ADW profile: test layers, protected actions (never edit an applied
  migration, service role only in the two named `apps/web` scripts, no em-dashes).
- `docs/design/multi-tenant.md` - D10 "Online", the UNIQUE rule and UNIQUE table (section around
  line 242 to 290), the testing plan (section 7: every new table needs isolation tests).
- `docs/conditional-docs.md` - index; add the new doc entries.
- `apps/guest-communication-agent/AGENTS.md` - `steppedSpan`, comment rules, integration test rules
  (`probeFetch`, `REQUIRE_LOCAL_STACK`).
- `apps/guest-communication-agent/ENGINEERING.md` - Inngest function conventions.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - the #61 suite this reuses.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - guest-reply, fallback
  replies, `save_assistant_reply`, the conversation token.
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md` - escalation semantics
  and `fixture-tenant.ts` for integration tests.
- `supabase/app_docs/tenant-core-schema.md` - how to add a tenant table, its RLS and pgTAP tests.
- `supabase/app_docs/guest-conversation-agent-rls.md` - agent token reads of `message_turn`.
- `supabase/app_docs/unanswered-question-inbox.md` - `unanswered_question`, its guard trigger,
  `answer_unanswered_question`.
- `supabase/app_docs/plan-limits-cost-tracking.md` - `llm_call`, `usage_event`, `admin:usage`.
- `apps/guest-communication-agent/evals/tenant-agent/judge.ts` - the #61 judge; moves to `src/judges/`.
- `apps/guest-communication-agent/evals/tenant-agent/runner.ts` - `factsBlock`, `searchResultsIn`
  (move to `src/judges/inputs.ts`), uses the judge.
- `apps/guest-communication-agent/evals/tenant-agent/scoring.ts` - `percent` and the escalation
  precision/recall math in `aggregate` (extract to `src/judges/metrics.ts`).
- `apps/guest-communication-agent/evals/tenant-agent/cli.ts`, `types.ts` - judge imports, `JudgeUsage`.
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` - imports `factsBlock`
  from the runner; update its import.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - `ReplyTurn` shape saved per
  reply (read only, not changed), `GUEST_REPLY_CONCURRENCY` pattern.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `createAgentClient`, `failOn`,
  `UnitFacts`, the unit/property read inside `load()` (extract a reusable `readUnitFacts`).
- `apps/guest-communication-agent/src/tenant-agent/agent-token.ts` - `mintAgentToken`,
  `readAgentSigningKey`.
- `apps/guest-communication-agent/src/tenant-agent/llm-calls.ts` - `LlmPurpose`, `insertLlmCall`,
  `withLlmCallRecord`, `recordLlmCallSafely`.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - `buildSystemPrompt` (unit facts
  text for the judge, via `factsBlock`), fallback texts.
- `apps/guest-communication-agent/src/tenant-agent/escalate-tool.ts`, `search-tool.ts` - tool names,
  `ESCALATED_TEXT`, `formatSearchResults`.
- `apps/guest-communication-agent/src/tenant-agent/sweeper.ts`, `reservation-sweeper.ts` - cron
  pattern with a pure core and injected deps; service-role id-only reads.
- `apps/guest-communication-agent/src/tenant-agent/events.ts` - event name/id/zod schema pattern.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts` - register the two new functions.
- `apps/guest-communication-agent/src/lib/supabase.ts` - `createAdminClient`.
- `apps/guest-communication-agent/src/lib/openrouter.ts` - `openrouter`, `openRouterCostUsd`.
- `apps/guest-communication-agent/package.json` - new scripts.
- `apps/guest-communication-agent/tests/tenant-agent/memoizing-step.ts`, `fake-agent-db.ts`,
  `local-stack.ts`, `fixture-tenant.ts`, `require-local-stack.ts` - test helpers to reuse.
- `apps/web/scripts/admin-usage.ts`, `admin-usage-report.ts`, `admin-usage.unit.test.ts` - exclude
  `eval_judge` from tenant cost.
- `supabase/migrations/20261216080914_plan_limits_cost_tracking.sql` - `llm_call` definition
  (read only; changed by the new migration).
- `supabase/migrations/20261215154834_unanswered_question_inbox.sql`,
  `20261216061402_answer_question_client_id_scope.sql` - the question table, its guard trigger and
  the host answer function (read only).
- `supabase/migrations/20261210174336_tenant_core_invariants.sql` - `tenant` column grants
  (only `name` is owner-updatable; `eval_consent` must stay service-role only).
- `supabase/tests/00000-test-helpers.sql` - `seed_two_tenants`, `authenticate_as*`.
- `supabase/tests/rls_enabled.test.sql` - add `has_table` rows for the two new tables.
- `supabase/tests/message_turn.test.sql`, `unanswered_question.test.sql` - isolation test style.
- `knip.json` - add `evals/online/**/*.ts` to the agent workspace's `project`.

### New Files

- `supabase/migrations/<timestamp>_online_evals.sql` - created with
  `yarn supabase migration new online_evals`.
- `supabase/tests/eval_score.test.sql` - isolation, privileges, UNIQUE under repeated insert, guards.
- `supabase/tests/eval_candidate.test.sql` - isolation, consent, UNIQUE under a repeated answer
  trigger, redaction.
- `supabase/tests/eval_reply_candidates.test.sql` - window, sample bucket, fallback and scored
  skips, new judge version, budget and report functions, service-role only.
- `apps/guest-communication-agent/src/judges/judge-call.ts` - one structured judge model call
  (throws on error, returns output, usage, cost and the model that answered).
- `apps/guest-communication-agent/src/judges/groundedness.ts` - the moved #61 prompt, schema,
  `GROUNDEDNESS_JUDGE_VERSION`, `groundednessPrompt(input)`.
- `apps/guest-communication-agent/src/judges/escalation.ts` - the escalation judge prompt, schema,
  `ESCALATION_JUDGE_VERSION`.
- `apps/guest-communication-agent/src/judges/version.ts` - `judgeVersion(prompt)`.
- `apps/guest-communication-agent/src/judges/inputs.ts` - `factsBlock`, `searchResultsIn`,
  `turnEvidence(turnMessages)` (search results and tool calls from a stored turn).
- `apps/guest-communication-agent/src/judges/metrics.ts` - `percent`, `escalationRates`.
- `apps/guest-communication-agent/src/online-evals/config.ts` - env parsing with defaults.
- `apps/guest-communication-agent/src/online-evals/sample.ts` - `sampleBucket`, `inSample`,
  `planSample` (caps, ordering, events).
- `apps/guest-communication-agent/src/online-evals/events.ts` - event name, id, zod schema.
- `apps/guest-communication-agent/src/online-evals/eval-db.ts` - `createEvalReadStore`
  (conversation token) and `createEvalScoreStore` (service role).
- `apps/guest-communication-agent/src/online-evals/score-reply.ts` - `runScoreReply` and the
  `online-eval-score` Inngest function.
- `apps/guest-communication-agent/src/online-evals/sampler.ts` - `runSampler` and the
  `online-eval-sampler` Inngest function.
- `apps/guest-communication-agent/src/online-evals/report.ts` - `summariseOnlineReport`,
  `formatOnlineReport` (pure).
- `apps/guest-communication-agent/src/online-evals/candidates.ts` - `toCandidateFixtures` (pure).
- `apps/guest-communication-agent/evals/online/report-cli.ts` - `eval:online-report`.
- `apps/guest-communication-agent/evals/online/export-candidates-cli.ts` - `eval:export-candidates`.
- `apps/guest-communication-agent/evals/online/consent-cli.ts` - `eval:consent`.
- `apps/guest-communication-agent/tests/online-evals/sample.unit.test.ts`
- `apps/guest-communication-agent/tests/online-evals/score-reply.unit.test.ts`
- `apps/guest-communication-agent/tests/online-evals/report.unit.test.ts`
- `apps/guest-communication-agent/tests/online-evals/candidates.unit.test.ts`
- `apps/guest-communication-agent/tests/online-evals/judges.unit.test.ts`
- `apps/guest-communication-agent/tests/online-evals/online-evals-smoke.unit.test.ts` - whole path,
  mocked judge, no network.
- `apps/guest-communication-agent/tests/online-evals/online-evals.integration.test.ts` - against the
  local Supabase (skips when it is down).
- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` - the feature doc.

## Implementation Plan

### Phase 1: Foundation

Database first (migration plus pgTAP), then the shared judge code moved out of the offline suite
with the offline smoke test still green. After this phase nothing new runs, but the schema, the
sample hash and the judge prompts and versions exist and are tested.

### Phase 2: Core Implementation

The pure sampling planner, the two stores, the scoring run and the sampler run, each with injected
dependencies so unit tests and the smoke test run them with fakes and `memoizingStep`.

### Phase 3: Integration

Register the Inngest functions, add the three CLIs and the report and export formatting, exclude
`eval_judge` from `admin:usage` tenant cost, integration test against the local stack, docs.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration file

- Run `yarn supabase migration new online_evals` from the repository root. Never edit an existing
  file in `supabase/migrations/`. Write a header comment in the style of the other migrations:
  issue #93, `docs/design/multi-tenant.md` D10 "Online", a numbered list of what the file does.

### 2. Migration: `tenant.eval_consent` and `llm_call` changes

- `alter table public.tenant add column eval_consent boolean not null default false;` with a
  comment: opt-in to anonymised host answers becoming candidate eval cases; set only by the
  service role (`eval:consent`). Do not grant update on it to `authenticated` (only `name` is
  granted, see `20261210174336_tenant_core_invariants.sql`).
- `llm_call`: drop and re-add the `purpose` check (find its generated name, `llm_call_purpose_check`)
  as `purpose in ('guest_reply', 'embedding', 'eval_judge')`; add
  `constraint llm_call_tenant_id_id_key unique (tenant_id, id)` (target of the composite foreign key
  from `eval_score`). Update the table comment: `eval_judge` rows are platform cost, never charged
  to the tenant.

### 3. Migration: `eval_score`

- Columns: `id uuid pk default gen_random_uuid()`, `tenant_id uuid not null references
public.tenant (id) on delete cascade`, `conversation_id uuid not null`, `message_id uuid not null`,
  `judge text not null check (judge in ('groundedness', 'escalation'))`, `judge_version text not null
check (char_length(judge_version) between 1 and 100)`, `verdict text not null check (verdict in
('pass', 'fail', 'unsure'))`, `score numeric(4, 3) null check (score between 0 and 1)`, `reason text
not null check (char_length(reason) <= 1000)`, `model text not null check (char_length(model)
between 1 and 200)`, `llm_call_id uuid null`, `created_at timestamptz not null default now()`.
- Constraints: `eval_score_message_fkey foreign key (tenant_id, conversation_id, message_id)
references public.message (tenant_id, conversation_id, id) on delete cascade`;
  `eval_score_llm_call_fkey foreign key (tenant_id, llm_call_id) references public.llm_call
(tenant_id, id) on delete set null (llm_call_id)`; `eval_score_message_id_judge_judge_version_key
unique (message_id, judge, judge_version)`.
- Indexes: `(tenant_id, created_at)` (budget and report); `(tenant_id, conversation_id, message_id)`
  (covers the message foreign key); partial `(tenant_id, llm_call_id) where llm_call_id is not null`.
- `eval_score_tenant_id_immutable` trigger with `private.prevent_tenant_id_change()`.
- A BEFORE INSERT guard (security invoker, `set search_path = ''`) that raises 23514 when the
  message is not `role = 'assistant'` (same style as `private.unanswered_question_before_write`).
- RLS: enable; `eval_score_select_member for select to authenticated using (tenant_id in (select
private.member_tenant_ids()))`. No insert, update or delete policy. `revoke all on table
public.eval_score from anon, authenticated; grant select on table public.eval_score to
authenticated;`. Table comment naming the UNIQUE and what it prevents.

### 4. Migration: `eval_candidate`, redaction and the answer trigger

- `private.redact_contact_details(value text) returns text` (immutable, `set search_path = ''`,
  revoked from public): replace emails (`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`) with
  `[email]`, then phone numbers with `[phone]`: a `+` followed by at least 7 digits with optional
  spaces, dots, dashes or parentheses between them, or any run of at least 9 digits with those
  separators. Dates (`2026-12-16`, 8 digits), times, door codes (4 to 6 digits) and prices stay.
  Document the rule in the function comment.
- Table `eval_candidate`: `id uuid pk`, `tenant_id uuid not null references public.tenant (id) on
delete cascade`, `unanswered_question_id uuid not null`, `property_unit_id uuid null`, `question
text not null check (char_length(question) between 1 and 2000)`, `guest_message text not null
check (char_length(guest_message) between 1 and 8000)`, `answer text not null check
(char_length(answer) between 1 and 8000)`, `created_at timestamptz not null default now()`.
  Constraints: `eval_candidate_question_fkey foreign key (tenant_id, unanswered_question_id)
references public.unanswered_question (tenant_id, id) on delete cascade`;
  `eval_candidate_unit_fkey foreign key (tenant_id, property_unit_id) references
public.property_unit (tenant_id, id) on delete set null (property_unit_id)`;
  `eval_candidate_unanswered_question_id_key unique (unanswered_question_id)`. Index
  `(tenant_id, created_at)` and partial `(tenant_id, property_unit_id)`. tenant_id immutability
  trigger. RLS: enable, member select policy as for `eval_score`, revoke all from anon and
  authenticated, grant select to authenticated.
- `private.eval_candidate_after_answer()` trigger function, security definer, `set search_path =
''`, revoked from public; `create trigger unanswered_question_eval_candidate after update of
status on public.unanswered_question for each row when (old.status = 'open' and new.status =
'answered') execute function ...`. Body: return when `tenant.eval_consent` is false; find the
  newest `role = 'host'` message with `reply_to_message_id = new.message_id` in the same tenant and
  conversation (return when none: a status change without an answer message); read the guest
  message and the conversation's `property_unit_id`; `insert ... values (redacted question, redacted
guest message, redacted answer) on conflict (unanswered_question_id) do nothing`. Wrap the insert
  in `begin ... exception when others then raise warning ...; end;` so a candidate can never fail
  the host's answer transaction (say so in a one-line comment).

### 5. Migration: service-role functions for the job and the report

All `security definer`, `set search_path = ''`, `revoke all ... from public, anon, authenticated;
grant execute ... to service_role;`, with comments (issue #93, D10). They return ids, counts and sums,
never message content, like `unanswered_guest_messages`.

- `private.eval_sample_bucket(message_id uuid) returns integer` (immutable): first 7 hex characters
  of `sha256(convert_to(message_id::text, 'UTF8'))` read as an integer, modulo 100:
  `(('x' || left(encode(extensions.sha256(...) or pg_catalog.sha256(...), 'hex'), 7))::bit(28)::int) % 100`
  (use whichever `sha256` resolves with an empty `search_path`; `pg_catalog.sha256(bytea)` exists in
  Postgres 11+). The TypeScript `sampleBucket` in task 9 must compute the same value.
- `public.eval_reply_candidates(groundedness_version text, escalation_version text, sample_percent
integer, max_rows integer default 1000, as_of timestamptz default now(), only_tenant uuid default
null) returns table (tenant_id uuid, conversation_id uuid, message_id uuid, created_at timestamptz,
missing_judges text[])`. Checks `sample_percent between 0 and 100` and `max_rows between 0 and
5000` (else 22023). Rows: `message.role = 'assistant'`, `created_at` in `[as_of - 48 hours,
as_of - 10 minutes]`, the replied-to message exists with `role = 'guest'`, a `message_turn` exists
  whose `turn_messages->'messages'` is a JSON array and whose `(turn_messages->>'fallback')` is
  `'false'` (fallback replies and old rows without the field are skipped),
  `private.eval_sample_bucket(id) < sample_percent`, and at least one of the two judges has no
  `eval_score` row with its current version; `missing_judges` lists those judges. Order by
  `created_at, id`, limit `max_rows`. `only_tenant` is for tests (like `claim_outbox`).
- `public.eval_budget_today(as_of timestamptz default now()) returns jsonb`:
  `{"spent_usd": <sum of llm_call.cost_usd where purpose = 'eval_judge' and started_at >= UTC day
start of as_of>, "scored_by_tenant": {<tenant_id>: <count of distinct message_id in eval_score
created since that day start>}}`.
- `public.eval_online_report(since timestamptz) returns table (tenant_id uuid, tenant_name text,
replies_scored integer, groundedness_pass integer, groundedness_fail integer, groundedness_unsure
integer, escalation_tp integer, escalation_fp integer, escalation_fn integer, escalation_tn integer,
escalation_unsure integer, judge_cost_usd numeric)`: per tenant with scores since `since`. For an
  `escalation` score, "escalated" means an `unanswered_question` exists for the reply's
  `reply_to_message_id`: pass and escalated = tp, fail and escalated = fp, fail and not escalated =
  fn, pass and not escalated = tn. `judge_cost_usd` sums `eval_judge` `llm_call` rows of the tenant
  since `since`. Only the latest judge version per judge counts (pass the versions as arguments:
  `groundedness_version text, escalation_version text`).

### 6. pgTAP tests

- `supabase/tests/rls_enabled.test.sql`: add `has_table` for `eval_score` and `eval_candidate` and
  raise `plan()` by 2.
- `supabase/tests/eval_score.test.sql` (use `tests.seed_two_tenants()`, add an assistant reply with
  a `message_turn` per tenant, insert scores as postgres): member of A reads only A's rows; member of
  B reads nothing of A (and the reverse); guests, a stranger, anon and the agent token read nothing;
  `authenticated` cannot insert, update or delete (42501); inserting the same (`message_id`,
  `judge`, `judge_version`) twice raises 23505 and `insert ... on conflict do nothing` leaves one row;
  a different `judge_version` inserts a second row; a score on a guest message raises 23514; a score
  pointing at tenant B's message with tenant A's id fails the composite foreign key; `llm_call`
  accepts `purpose = 'eval_judge'` and still rejects an unknown purpose; `tenant_id` cannot change.
- `supabase/tests/eval_candidate.test.sql`: answer A's open question through
  `answer_unanswered_question` as A's owner with `eval_consent = false`: no candidate; set
  `eval_consent = true` (as postgres), answer another question: one candidate with the redacted
  question, guest message and answer (an email and a `+351 912 345 678` become `[email]` and
  `[phone]`; `2026-12-16`, `15:00` and `4821` stay); calling `answer_unanswered_question` again with
  the same `client_message_id` and a repeated `insert ... on conflict (unanswered_question_id) do
nothing` keep one row; a direct second insert for the same question raises 23505; member of B reads
  nothing of A; guests, anon and the agent read nothing; `authenticated` cannot insert; an owner
  cannot `update tenant set eval_consent` (42501); a dismissed question creates no candidate.
- `supabase/tests/eval_reply_candidates.test.sql` (pass `only_tenant` and a fixed `as_of`): a fixed
  uuid gives the same `eval_sample_bucket` as the constant asserted in `sample.unit.test.ts` (pick
  the uuid and write the expected value in both tests); `sample_percent = 100` returns a reply in the
  window, `0` returns nothing; a reply older than 48 hours or newer than 10 minutes is not returned;
  a fallback reply (`turn.fallback = true`) is not returned; a reply with both judges scored at the
  current versions is not returned, with one scored `missing_judges` holds the other, with a new
  version it is returned again; calling it twice returns the same rows; `eval_budget_today` sums
  only `eval_judge` cost and counts distinct scored replies; `eval_online_report` counts tp, fp, fn,
  tn as defined; `authenticated` and anon cannot execute any of the three functions.

### 7. Move the #61 judge into `src/judges/` (reuse, not copy)

- `src/judges/version.ts`: `judgeVersion(prompt: string): string` = first 12 hex characters of
  `sha256(prompt)` (`node:crypto`).
- `src/judges/judge-call.ts`: `callJudge<T>({ model, system, prompt, schema })` using
  `generateText` with `Output.object`, `openrouter.chat(model)`, `maxRetries: 1`; returns `{ output,
model: result.response.modelId ?? model, inputTokens, outputTokens, costUsd }` and **throws** on
  error (so `withLlmCallRecord` writes an error row and Inngest retries).
- `src/judges/groundedness.ts`: move `JUDGE_PROMPT` text unchanged (rename
  `GROUNDEDNESS_JUDGE_PROMPT`), `verdictSchema`, `JudgeInput`, `judgePrompt` and
  `DEFAULT_JUDGE_MODEL` from `evals/tenant-agent/judge.ts`; export `GROUNDEDNESS_JUDGE_VERSION =
judgeVersion(GROUNDEDNESS_JUDGE_PROMPT)` and `judgeGroundedness(model, input)` built on
  `callJudge`.
- `src/judges/escalation.ts`: new prompt in the same style (data in tags, injection rule): inputs
  `<facts>`, `<search_results>`, `<host_messages>`, `<guest_message>`, `<agent_escalated>` (yes or
  no), `<reply>`; question: could the inputs answer the guest's question? Output `{ "expected":
"answer" | "escalate" | "unsure", "reason": string }`. `ESCALATION_JUDGE_VERSION`,
  `judgeEscalation(model, input)`.
- `src/judges/inputs.ts`: move `factsBlock` and `searchResultsIn` from `evals/tenant-agent/runner.ts`;
  add `turnEvidence(messages: unknown)` returning `{ searchResults: string[], toolCalls: { name,
input }[] }` from stored `ModelMessage[]` (tolerates unknown shapes, returns empty lists).
- `src/judges/metrics.ts`: move `percent` from `scoring.ts`; add `escalationRates({ tp, fp, fn })`
  returning `{ precision, recall }` (percent, null on a zero denominator) and use it in
  `scoring.ts`'s `aggregate` instead of its inline math.
- Offline suite: `evals/tenant-agent/judge.ts` keeps only `createJudge(model): Judge` (the
  catch-and-return wrapper the runner expects) built on `judgeGroundedness`, and re-exports nothing
  else; update imports in `runner.ts`, `cli.ts` and the smoke test. The offline behaviour,
  report and `evals/baseline.json` must not change.
- Add `judges.unit.test.ts`: the version is stable for the same text and changes when the text
  changes; `turnEvidence` extracts the search text and tool calls from a `ReplyTurn.messages` built
  the way `guest-reply.ts` builds it, and returns empty lists for `[]` and garbage;
  `escalationRates` matches the old inline numbers; the escalation prompt carries the injection rule.

### 8. `llm_call` purpose in TypeScript

- `src/tenant-agent/llm-calls.ts`: `LlmPurpose` gains `"eval_judge"`; `insertLlmCall` takes an
  optional `id` (sent when given) so the service-role caller knows the row id without reading it
  back. Extend `llm-calls.unit.test.ts` for the id.

### 9. Config, sampling and events

- `src/online-evals/config.ts`: `readOnlineEvalConfig(env = process.env)` with zod and defaults:
  `ONLINE_EVAL_SAMPLE_PERCENT` 20 (0 to 100), `ONLINE_EVAL_TENANT_DAILY_CAP` 30,
  `ONLINE_EVAL_DAILY_USD_CAP` 1.00, `ONLINE_EVAL_JUDGE_MODEL` `DEFAULT_JUDGE_MODEL`,
  `ONLINE_EVAL_EST_COST_PER_JUDGE_USD` 0.001, `ONLINE_EVAL_REPORT_MIN_GROUNDEDNESS` 80,
  `ONLINE_EVAL_REPORT_MIN_SCORED` 10. An invalid value logs a warning and uses the default (the
  cron never fails on config).
- `src/online-evals/events.ts`: `ONLINE_EVAL_REPLY_SAMPLED_EVENT = "online-eval/reply.sampled"`,
  `onlineEvalEventId(messageId, judge, version)` = `eval-<message_id>-<judge>-<judge_version>`, zod
  schema `{ tenant_id, conversation_id, message_id (z.guid()), judge (enum), judge_version }`.
- `src/online-evals/sample.ts` (pure, no I/O):
  - `sampleBucket(messageId)`: same algorithm as `private.eval_sample_bucket`; `inSample(id,
percent)`.
  - `planSample({ candidates, budget, config, versions })` returns `{ events, stopped: { tenant:
string[], usd: boolean } }`: keep candidates `inSample` (defence in depth over the SQL filter),
    oldest first; per tenant at most `cap - scoredToday` replies; globally at most
    `floor((usdCap - spent) / (estPerJudge * judgesPerReply))` judge events, none when `spent >=
usdCap`; one event per missing judge with the deterministic id. Pure and deterministic: same
    input, same output.
  - `sample.unit.test.ts`: the bucket of the fixed uuid equals the constant in the pgTAP test;
    `planSample` twice over the same input returns identical events; changing the order of
    candidates does not change the selected set; the per-tenant cap stops tenant A at 30 while B
    continues and reports A in `stopped.tenant`; the USD cap with `spent >= cap` returns no events
    and `stopped.usd = true`; a partly spent budget limits the count; a candidate with one missing
    judge yields one event; ids follow `eval-<message_id>-<judge>-<judge_version>`.

### 10. Stores

- `src/online-evals/eval-db.ts`:
  - `createEvalReadStore(ids: { tenantId, conversationId }, key, makeClient = createAgentClient)`
    with `loadJudgeInputs(messageId)`, minting a conversation token per call like `agent-db.ts`.
    Reads, all under RLS of that one conversation: the assistant message (`role = 'assistant'`), its
    `message_turn`, the replied-to guest message, `host` messages of the conversation created before
    the reply, whether an `unanswered_question` exists for the guest message, and the unit facts.
    Returns `null` when the reply is missing, not an assistant message, has no turn, the turn is a
    fallback or has no `messages` array, or the guest message is missing. Otherwise `{ reply,
guestMessage, hostMessages, facts: UnitFacts, searchResults, toolCalls, escalated }` using
    `turnEvidence`.
  - Extract the unit/property read in `agent-db.ts` `load()` into an exported
    `readUnitFacts(db, conversationId)` used by both `load()` and the eval store (no behaviour
    change; `agent-db.unit.test.ts` stays green).
  - `createEvalScoreStore(makeClient = createAdminClient)`: `candidates(args)` (rpc
    `eval_reply_candidates`), `budgetToday(asOf)` (rpc `eval_budget_today`), `isScored(messageId,
judge, version)`, `insertScore(row)` (`upsert` with `onConflict:
"message_id,judge,judge_version", ignoreDuplicates: true`, which is `ON CONFLICT DO NOTHING`),
    `recordJudgeCall(tenantId, record)` (`insertLlmCall` with a fresh `crypto.randomUUID()` id,
    returns the id).

### 11. The scoring run

- `src/online-evals/score-reply.ts`: `runScoreReply({ data, runId, step, deps })` with deps `{
readStore, scoreStore, judgeGroundedness, judgeEscalation, config, now }`. Steps (each through
  `steppedSpan` per `AGENTS.md`, named functions inside):
  1. `check`: `isScored` (skip `already_scored`) and `budgetToday` (skip `usd_cap` when `spent_usd >=
cap`, with a `console.warn`).
  2. `load`: `loadJudgeInputs`; `null` skips (`not_eligible`).
  3. `judge`: build the input (facts via `factsBlock(buildSystemPrompt(facts, now))`) and call the
     right judge inside `withLlmCallRecord({ conversationId, runId, purpose: "eval_judge", model },
record, ...)` where `record` calls `scoreStore.recordJudgeCall` and keeps the id only when the
     insert succeeded (the call goes through `recordLlmCallSafely`, so a failed record never fails
     the step). Map to `{ verdict, score: null, reason (max 1000 chars), model, llmCallId }`:
     groundedness `grounded` true = pass, false = fail, reason = the unsupported claims joined;
     escalation `unsure` = unsure, else pass when `expected` matches `escalated`.
  4. `save`: `insertScore` with ON CONFLICT DO NOTHING.
     Never writes a `usage_event` and never calls `reserve_reply`.
- `onlineEvalScoreFunction`: id `online-eval-score`, trigger `ONLINE_EVAL_REPLY_SAMPLED_EVENT`,
  `concurrency: [{ limit: 2, key: "event.data.tenant_id" }]`, `retries: 2`; parse with zod, invalid =
  skipped; deps built per event with the conversation from the event.
- `score-reply.unit.test.ts` (fakes plus `memoizingStep`): a groundedness pass and a fail are
  saved with the right verdict and `llm_call_id`; an escalation judged `escalate` on an escalated
  reply passes, on an answered reply fails, `unsure` is `unsure`; a fallback reply (`loadJudgeInputs`
  returns null) calls no judge; an already scored reply calls no judge; the USD cap reached calls no
  judge and does not throw; the `llm_call` record has purpose `eval_judge` and the conversation id;
  a judge error records an error row and rethrows; a failed `recordJudgeCall` leaves `llm_call_id`
  null and still saves; a retried run after the judge step reuses the memoized verdict (judge called
  once).

### 12. The sampler

- `src/online-evals/sampler.ts`: `runSampler({ step, deps })`: step `find-candidates` (rpc with the
  current versions, `config.samplePercent`), step `budget`, `planSample`, log every cap that
  stopped (`console.warn`, tenant ids only), `step.sendEvent("send-eval-events", events)` when
  there are any; returns `{ candidates, sent, stoppedTenants, usdCapReached }`. Never throws for a
  cap.
- `onlineEvalSamplerFunction`: id `online-eval-sampler`, `triggers: [{ cron: "40 * * * *" }]` (away
  from `:15` of the reservation sweeper).
- Register both functions in `src/app/api/inngest/route.ts`.

### 13. Smoke test of the whole path (no network)

- `tests/online-evals/online-evals-smoke.unit.test.ts`: an in-memory database fake (replies with
  turns, one fallback reply, one reply of tenant B, scores keyed by (`message_id`, `judge`,
  `judge_version`) with ON CONFLICT DO NOTHING semantics, `llm_call` rows), a mocked judge (no
  `openrouter`, assert `fetch` is never called with `vi.spyOn(globalThis, "fetch")`), `memoizingStep`
  with a fake `sendEvent` that delivers events to `runScoreReply`. Assert: run 1 scores the sampled
  non-fallback replies with both judges, writes `eval_judge` cost rows and no `usage_event`; run 2
  over the same window sends no event and scores nothing new; a rerun of the same event (Inngest
  retry) leaves one row; the per-tenant cap stops tenant A at the cap; the report built from the
  fake rows with `summariseOnlineReport` lists the low-groundedness tenant first.

### 14. Report and candidate export

- `src/online-evals/report.ts` (pure): `summariseOnlineReport(rows, { minGroundedness, minScored
})` computes per tenant groundedness pass rate (pass over pass plus fail, `unsure` excluded and
  shown), escalation precision and recall via `escalationRates`, judge cost, and a `belowThreshold`
  flag (rate below the threshold with at least `minScored` scored replies); sort below-threshold
  first, then by pass rate ascending, then name. `formatOnlineReport` prints a plain table plus
  totals (replies, cost) and the judge versions.
- `src/online-evals/candidates.ts` (pure): `toCandidateFixtures(rows)` returns a JSON-able list of
  draft cases in the #61 case format for a human to edit: `{ id: "candidate-<first 8 of
unanswered_question_id>", category: "host_answer", description, fixture: "TODO", property:
"TODO", unit: "TODO", question: <guest_message>, thread: [], expect: { mustSearch: true,
escalation: "either" }, source: { tenantId, unansweredQuestionId, propertyUnitId, escalatedQuestion,
hostAnswer, createdAt } }`, typed with `Omit<EvalCase, ...>` from `evals/tenant-agent/types.ts`
  where possible, or a local type if importing across the `src/` boundary is not wanted.
- `report.unit.test.ts`, `candidates.unit.test.ts`: rates, null on empty denominators, ordering,
  threshold needs the minimum count; candidate ids and shape.
- `evals/online/report-cli.ts`: `parseArgs` with `--days <1-90>` (default 7); exit 2 on bad usage or
  missing `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`; calls `eval_online_report(since, versions)`
  with `createAdminClient()` and prints `formatOnlineReport`.
- `evals/online/export-candidates-cli.ts`: `--tenant <uuid>` (optional), `--since <YYYY-MM-DD>`
  (optional), `--out <path>` (default `evals/results/candidates-<timestamp>.json`, gitignored);
  reads `eval_candidate` with the service role, writes the fixtures JSON, prints the count and
  the reminder that nothing is added to the suite.
- `evals/online/consent-cli.ts`: `--tenant <uuid> --on|--off`; updates `tenant.eval_consent` with
  the service role and prints the new value; refuses an unknown tenant.
- `package.json` scripts (same env loading as `eval`):
  `"eval:online-report": "tsx --env-file-if-exists=.env.development evals/online/report-cli.ts"`,
  `"eval:export-candidates": "tsx --env-file-if-exists=.env.development evals/online/export-candidates-cli.ts"`,
  `"eval:consent": "tsx --env-file-if-exists=.env.development evals/online/consent-cli.ts"`.
- `knip.json`: add `"evals/online/**/*.ts"` to the agent workspace's `project`.

### 15. `admin:usage` excludes judge cost

- `apps/web/scripts/admin-usage.ts`: select `purpose` too. `admin-usage-report.ts`
  `summarizeUsage` skips `purpose = 'eval_judge'` rows (platform cost, not a tenant cost).
  Extend `admin-usage.unit.test.ts`: an `eval_judge` row changes neither cost, call count nor margin.

### 16. Integration test against the local stack

- `tests/online-evals/online-evals.integration.test.ts`, skipped through `localAgentStack()` /
  `localServiceStack()` like the other agent integration tests (fails under `REQUIRE_LOCAL_STACK=1`).
  Use `fixture-tenant.ts` for a tenant with a conversation, a guest message and an assistant reply
  saved through `save_assistant_reply` with a real `ReplyTurn` (one search tool result, fallback
  false), plus a fallback reply. Pass a fixed `as_of` and `only_tenant`. Assert:
  `eval_reply_candidates` with percent 100 returns the normal reply and not the fallback;
  `createEvalReadStore(...).loadJudgeInputs` returns the search text, facts and guest message
  through the conversation token; `insertScore` twice keeps one row; a second
  `eval_reply_candidates` call then does not return the scored reply; `eval_budget_today` counts it.

### 17. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`: what is sampled and why
  (deterministic hash, window, skips), the two judges and their versions, the caps and how a cap
  shows up in the logs, the data flow and isolation (conversation token for content, service role
  for ids and writes), how to read the report (pass rate, precision, recall, `unsure`, threshold),
  the consent flag and `eval:consent`, the redaction rule, `eval:export-candidates`, config env vars,
  and cost per day at the defaults (measure one judge call with the default model during
  implementation if possible, else state the estimate: about USD 0.001 per judge call, 2 per reply,
  30 replies per tenant per day = about USD 0.06 per tenant per day, never more than the USD 1.00
  global cap).
- `apps/guest-communication-agent/README.md`: list the three new scripts.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`: the judge prompt now
  lives in `src/judges/groundedness.ts`.
- `supabase/app_docs/plan-limits-cost-tracking.md`: `eval_judge` purpose, not counted by
  `admin:usage`.
- `docs/design/multi-tenant.md`: in D10 "Online", one line each for what was decided (hourly
  deterministic sample, caps, platform cost); add `eval_score (message_id, judge, judge_version)`
  and `eval_candidate (unanswered_question_id)` to the UNIQUE table.
- `docs/conditional-docs.md`: append under `apps/guest-communication-agent` an entry for
  `tenant-agent-online-evals.md` (when changing the online eval sampler, scorer or judges; when
  changing `eval_score`, `eval_candidate` or `tenant.eval_consent`; when reading the online report).
- No em-dashes anywhere (search the changed files for the U+2014 character before committing).

### 18. Browser coverage

- None: the change is in `apps/guest-communication-agent` (a webhook service, ADW never starts it),
  `supabase/` and a local `apps/web` script. No page changes, so no E2E spec and no screenshots.

### 19. Run the validation commands

- Run every command in `Validation Commands`, in order, and fix anything that fails without
  weakening a rule, type, RLS policy or test.

## Testing Strategy

### Unit Tests

- `sample.unit.test.ts`: bucket constant shared with pgTAP, stable plan across runs and orders,
  per-tenant cap, USD cap, one event per missing judge, event ids.
- `score-reply.unit.test.ts`: verdict mapping for both judges, skips (fallback, already scored, USD
  cap) call no judge, `eval_judge` `llm_call` with no `usage_event`, error path, memoized retry.
- `judges.unit.test.ts`: version hash, `turnEvidence`, `escalationRates`, prompt injection rule.
- `report.unit.test.ts`, `candidates.unit.test.ts`: report math and ordering; fixture JSON shape.
- `online-evals-smoke.unit.test.ts`: the whole path with a mocked judge and no network; a second run
  scores nothing new.
- `llm-calls.unit.test.ts`, `admin-usage.unit.test.ts`: the optional id; judge cost excluded.
- Existing `tenant-agent-suite.unit.test.ts` must stay green after the judge move (proves reuse did
  not change the offline suite).

### Test Coverage

- `supabase/tests/eval_score.test.sql` (pgTAP): tenant B reads nothing of A, only the service role
  writes, UNIQUE (`message_id`, `judge`, `judge_version`) holds under a repeated insert; fails
  without the new table.
- `supabase/tests/eval_candidate.test.sql` (pgTAP): consent gate, redaction, UNIQUE
  (`unanswered_question_id`) under a repeated answer and insert, isolation; fails without the
  trigger and table.
- `supabase/tests/eval_reply_candidates.test.sql` (pgTAP): window, bucket, fallback skip, a scored
  reply is not picked again, a new judge version is; fails without the functions.
- `apps/guest-communication-agent/tests/online-evals/sample.unit.test.ts` (Vitest unit): sample
  stability and both caps; nothing tests sampling today.
- `apps/guest-communication-agent/tests/online-evals/score-reply.unit.test.ts` (Vitest unit): skips
  and the platform-cost record; catches a judge call that would be charged to the tenant or a
  fallback reply being judged.
- `apps/guest-communication-agent/tests/online-evals/online-evals-smoke.unit.test.ts` (Vitest unit):
  end to end with a mocked judge, the second run scores nothing new.
- `apps/guest-communication-agent/tests/online-evals/online-evals.integration.test.ts` (Vitest
  integration): the real SQL, RLS and conversation token work together.
- `apps/web/scripts/admin-usage.unit.test.ts` (Vitest unit, extended): judge cost never lands in a
  tenant's margin.

### Edge Cases

- A reply exactly 10 minutes or 48 hours old (inclusive bounds, asserted in pgTAP).
- Fallback, limit and holding replies (`turn.fallback = true`) and old turns without `messages`.
- A reply whose guest message was deleted (cascade) or is not a guest message.
- Two overlapping sampler runs and Inngest retries of a score run: UNIQUE plus ON CONFLICT plus the
  memoized judge step, never two rows, at most one paid call per (reply, judge, version) per event.
- A judge prompt edit: new version hash, the same replies become candidates again.
- The USD cap reached between planning and scoring (concurrent runs): the score run re-checks and
  skips.
- `sample_percent` 0 and 100; a tenant with zero replies; an empty window.
- Report denominators of zero (precision or recall null, printed as `-`); a tenant under the minimum
  count is never flagged.
- Host answers twice (same `client_message_id`), a teammate answers after the first
  (`already_answered`), a dismissed question, consent off: one or zero candidates.
- Redaction keeps dates, times, codes and prices; emails and phones with `+`, spaces, dots, dashes,
  parentheses are replaced; a candidate insert error never fails the host's answer.
- A judge that answers with invalid JSON: the call throws, an error `llm_call` row is written, the
  run retries, and after the last retry nothing is stored.
- Tenant isolation: the read store's token is scoped to the event's conversation, so an event with
  another tenant's ids reads nothing (RLS) and returns `null`.

## Acceptance Criteria

- One new migration; no applied migration edited; `supabase/legacy-migrations/` untouched.
- `eval_score` and `eval_candidate` exist with composite tenant foreign keys, RLS enabled, member
  read only, service role writes only, tenant_id immutability triggers, and the two UNIQUEs; pgTAP
  proves isolation and both UNIQUEs under a repeated insert.
- `tenant.eval_consent` defaults to false and is not updatable by members.
- The hourly sampler picks a deterministic `hash(message_id) mod 100 < sample_percent` sample of
  replies 10 minutes to 48 hours old without a score for the current judge version, skips fallback
  replies and replies with no guest message, applies the per-tenant (default 30) and global USD
  caps, logs and does not fail when a cap is reached, and sends events with id
  `eval-<message_id>-<judge>-<judge_version>`; the scorer runs with per-tenant concurrency 2.
- Judge inputs come only from the reply's conversation (conversation agent token); judge calls are
  recorded in `llm_call` with purpose `eval_judge` and never create a `usage_event`.
- The groundedness judge prompt is the #61 prompt moved to `src/judges/`, used by both suites; the
  offline suite's output and baseline are unchanged.
- `yarn workspace guest-communication-agent eval:online-report --days 7` prints per tenant replies
  scored, groundedness pass rate, escalation precision and recall and judge cost, tenants under the
  threshold first.
- A host answer on a consenting tenant creates exactly one redacted `eval_candidate`;
  `eval:export-candidates` writes them as fixture JSON; nothing is added to the suite automatically.
- Unit tests prove sample stability, caps, fallback skips and that a second run scores nothing new;
  the smoke test runs the whole path in `yarn turbo run test` with no network.
- Typecheck, lint, format, knip, unit tests, build and pgTAP pass. No em-dashes.
- The app doc covers sampling, caps, the report, consent and cost per day at the defaults.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of
  the moved judge, the new modules and the `admin:usage` change.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint rules.
- `yarn prettier --check .` - formatting of every changed file, including the plan and docs.
- `yarn knip` - no unused export left behind by the judge move; the new CLIs are reachable.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit tests,
  the online evals smoke test, the offline suite smoke test and the integration tests (skipped when
  the local stack is down).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - the Next.js
  build with the new Inngest functions registered.
- `yarn supabase start` - the local stack for the database tests (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including the three new ones and the updated
  `rls_enabled.test.sql`.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - again with the stack running, so
  `online-evals.integration.test.ts` runs instead of skipping.

## Notes

- No new dependency: `ai`, `zod`, `inngest`, `@supabase/supabase-js` and `node:crypto` cover it.
- Never run `yarn workspace guest-communication-agent eval` or the online CLIs against a hosted
  project from an ADW run; the CLIs read the app's env file and are operator tools.
- The issue says consent is "set by the admin script". The `apps/web` admin scripts are local-only
  and the profile allows the service role there only in `admin-set-plan.ts` and `admin-usage.ts`,
  so consent gets its own agent-workspace script (`eval:consent`), next to the other eval CLIs that
  already use `createAdminClient`. If the reviewer prefers it in `apps/web`, the profile's Protected
  list must change in the same pull request.
- The search results needed by the judges are already stored (`message_turn.turn_messages.messages`
  holds every `search_knowledge_base` tool result), so the reply path is not changed. Turns without a
  `messages` array (rows copied from the single-tenant schema) are simply not candidates.
- The judge version is a hash of the prompt text, so editing a prompt is enough to re-score; the
  report counts only the current versions.
- Escalation "precision" and "recall" treat "the judge says it should have escalated" as the truth:
  tp = escalated and judged right, fp = escalated but should have answered, fn = answered but should
  have escalated.
- Commits: no scope (multi-workspace: `supabase/`, `apps/guest-communication-agent`, `apps/web`,
  docs), Conventional Commits, no `Co-Authored-By`.
- Future: a host-facing quality card and alerts (M5), and using the escalation judge in the offline
  suite too.
