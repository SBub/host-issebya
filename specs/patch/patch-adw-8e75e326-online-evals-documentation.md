# Patch: Write the online evals documentation (spec step 17)

## Metadata

adw_id: `8e75e326`
review_change_request: `Issue #1: Spec step 17 (Documentation) is not implemented: no documentation file appears in git diff origin/develop --name-only. Missing: (a) apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md; (b) the three new scripts in apps/guest-communication-agent/README.md; (c) the pointer in tenant-agent-offline-evals.md to src/judges/groundedness.ts; (d) eval_judge purpose and its exclusion from admin:usage in supabase/app_docs/plan-limits-cost-tracking.md; (e) the D10 Online decisions and the two new UNIQUE rows in docs/design/multi-tenant.md; (f) the entry in docs/conditional-docs.md. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-93-adw-8e75e326-sdlc_planner-online-evals-sample-replies.md`
**Issue:** The code for online evals is on the branch, but none of the documentation from spec step 17 is.
Because the feature doc is missing, the acceptance criterion "The app doc covers sampling, caps, the
report, consent and cost per day at the defaults" cannot be checked. The doc it replaces also points
at the wrong place: `tenant-agent-offline-evals.md` still says the judge prompt is `JUDGE_PROMPT`
in `evals/tenant-agent/judge.ts`. The later `/document` phase writes only one feature doc and one
index line, so items (b) to (e) have to be done on this branch.
**Solution:** Add documentation only. Write one new feature doc and make small edits to five
existing docs. Every fact below was checked against the code on this branch. Change no code. Use no
em-dashes (U+2014).

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` (new)
- `apps/guest-communication-agent/README.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
- `supabase/app_docs/plan-limits-cost-tracking.md`
- `docs/design/multi-tenant.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Create `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`

Copy the plain, short-section style of `tenant-agent-offline-evals.md`. Use these sections, with these facts
(read the source files named here to confirm the wording):

- **Overview**: an hourly Inngest cron (`online-eval-sampler`, `40 * * * *`, `src/online-evals/sampler.ts`)
  picks a sample of real guest replies per tenant. It sends one event per reply and judge.
  `src/online-evals/score-reply.ts` scores each one with two LLM judges and stores the result in
  `eval_score`. This is platform quality monitoring (issue #93, D10 "Online"). The host never sees it.
- **What is sampled** (`src/online-evals/sample.ts`): a reply is in the sample when
  `hash(message_id) mod 100 < ONLINE_EVAL_SAMPLE_PERCENT`. The hash is deterministic, so a reply
  is always in or always out, and a rerun picks the same replies. The reply must be 10 minutes to
  48 hours old and must have no `eval_score` for the current judge version. Fallback replies and
  replies with no guest message are skipped. So are turns without a stored `messages` array
  (rows copied from the single-tenant schema).
- **The two judges** (`src/judges/`): groundedness (`groundedness.ts`, the #61 prompt, which the
  offline suite also uses) and escalation (`escalation.ts`). Each judge version is the first 12 hex
  characters of a sha256 of its prompt text (`src/judges/version.ts`, `CURRENT_JUDGE_VERSIONS` in
  `src/online-evals/versions.ts`). Editing a prompt makes a new version. A new version scores the
  same replies again (UNIQUE `message_id, judge, judge_version`), and the report counts only the
  current versions. Event id: `eval-<message_id>-<judge>-<judge_version>`. The scorer runs at most 2
  judge runs per tenant at a time.
- **Caps and how they show in the logs**: the per-tenant daily cap (`ONLINE_EVAL_TENANT_DAILY_CAP`,
  default 30 replies per UTC day) and the global daily USD cap (`ONLINE_EVAL_DAILY_USD_CAP`, default
  1.00, the sum of `eval_judge` `llm_call` cost). A reached cap never fails the run. It logs a warning
  with ids and counts only:
  `[online-evals] tenant daily cap (30) reached for <tenant ids>`,
  `[online-evals] daily USD cap (1) reached, spent <usd>`, and from the scorer, which checks again
  before each call, `[online-evals] daily USD cap reached (<spent> of <cap>), not scoring <message_id>`.
- **Data flow and isolation**: the service role reads only ids and counts (sampling, budget, report)
  and does every write (`eval_score`, `llm_call`). The judge reads the content (guest message,
  search results from `message_turn.turn_messages.messages`, reply, unit facts) only through the
  reply's own conversation agent token, so RLS limits it to that conversation. Judge calls write
  `llm_call` rows with purpose `eval_judge`. They never create a `usage_event`, so the tenant is
  never charged. `eval_score` and `eval_candidate`: members can read them, only the service role
  writes, and `tenant_id` cannot be changed.
- **Reading the report**: `yarn workspace guest-communication-agent eval:online-report [--days <1-90>]`
  (default 7). For each tenant it prints the replies scored, the groundedness pass rate (`unsure` is
  shown on its own and left out of the rate), escalation precision and recall, and the judge cost.
  Tenants below `ONLINE_EVAL_REPORT_MIN_GROUNDEDNESS` (default 80 percent) with at least
  `ONLINE_EVAL_REPORT_MIN_SCORED` (default 10) scored replies come first. How escalation is counted:
  the judge's verdict on whether the reply should have escalated is the truth. tp = escalated and the
  judge agrees. fp = escalated but the reply should have answered. fn = answered but the reply should
  have escalated.
- **Consent and candidates**: `tenant.eval_consent` (default false; members cannot update it). Set it
  with `yarn workspace guest-communication-agent eval:consent --tenant <uuid> --on|--off`. When a host
  answers an escalated question on a tenant that has consented, a trigger stores one `eval_candidate`
  per question (UNIQUE `unanswered_question_id`). The question, the guest message and the answer pass
  through `private.redact_contact_details`, which replaces email addresses with `[email]` and phone
  numbers with `[phone]`. The texts are cut to 2000, 8000 and 8000 characters.
  `eval:export-candidates [--tenant <uuid>] [--since <YYYY-MM-DD>] [--out <path>]` writes the
  candidates as fixture JSON for a human to review. Nothing is added to the suite automatically.
- **Configuration** (`src/online-evals/config.ts`; an invalid value logs a warning and uses the
  default): `ONLINE_EVAL_SAMPLE_PERCENT` (20), `ONLINE_EVAL_TENANT_DAILY_CAP` (30),
  `ONLINE_EVAL_DAILY_USD_CAP` (1), `ONLINE_EVAL_JUDGE_MODEL` (`DEFAULT_JUDGE_MODEL`,
  `openai/gpt-4.1-mini`), `ONLINE_EVAL_EST_COST_PER_JUDGE_USD` (0.001),
  `ONLINE_EVAL_REPORT_MIN_GROUNDEDNESS` (80), `ONLINE_EVAL_REPORT_MIN_SCORED` (10). The CLIs need
  `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. They are operator tools: never run them against a
  hosted project from an ADW run.
- **Cost per day at the defaults**: this is an estimate, not a measured number. About USD 0.001 per
  judge call, times 2 judges per reply, times 30 replies per tenant per day, is about USD 0.06 per
  tenant per day. The global cap means the total never goes above USD 1.00 per day. That is about
  16 tenants at the full per-tenant cap. After that, the cap stops scoring for the rest of the UTC
  day.
- **Tests**: `tests/online-evals/*.unit.test.ts` (sample stability, caps, fallback skips, a second
  run scores nothing new), `online-evals-smoke.unit.test.ts` (the whole path with no network),
  `online-evals.integration.test.ts` (local stack), and pgTAP `supabase/tests/eval_score.test.sql`,
  `eval_candidate.test.sql` and `eval_reply_candidates.test.sql`.

### Step 2: README and the offline evals doc

- `apps/guest-communication-agent/README.md`: directly after the `yarn eval` paragraph (around line 50),
  add one paragraph that lists `yarn eval:online-report`, `yarn eval:export-candidates` and
  `yarn eval:consent`, one clause each, and links `app_docs/tenant-agent-online-evals.md`.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`, section `## Judge` (line 110):
  replace "`JUDGE_PROMPT` in `evals/tenant-agent/judge.ts`" with the prompt in
  `src/judges/groundedness.ts` (shared with the online evals, see `tenant-agent-online-evals.md`),
  and say that `evals/tenant-agent/judge.ts` now only wires it into the suite. Before writing that
  sentence, grep `evals/tenant-agent/judge.ts` for the exported name and import, so the doc matches
  the code. Also fix the line 14 to 15 intro if it implies the judge code lives only under `evals/`.

### Step 3: Cost tracking doc and design doc

- `supabase/app_docs/plan-limits-cost-tracking.md`, "llm_call recording rules" (line 145): change it to
  "`purpose` is `guest_reply` (model call), `embedding`, or `eval_judge` (online eval judge call, a
  platform cost that is never charged to the tenant: no `usage_event`, and `admin:usage` leaves it
  out of a tenant's calls, cost and margin through `PLATFORM_PURPOSES` in
  `apps/web/scripts/admin-usage-report.ts`)."
- `docs/design/multi-tenant.md`, D10 "Online" (around line 722): keep the two existing bullets. Add
  one line for each decision:
  - an hourly, deterministic sample (`hash(message_id) mod 100 < percent`, replies 10 minutes to 48 hours old,
    fallback and no-guest replies skipped), scored once per judge version (`eval_score`);
  - caps: at most 30 scored replies per tenant per day and USD 1.00 per day in total; a reached cap
    is logged and never fails the run;
  - judge cost is a platform cost (`llm_call.purpose = 'eval_judge'`, never a `usage_event`, left
    out of `admin:usage`);
  - candidates only when `tenant.eval_consent` is on, with contact details redacted, one per
    question (`eval_candidate`), exported for a human to review.
- In the same file, add two rows to the UNIQUE table (after `kb_document.source_unanswered_question_id`,
  line 289), aligned with the table's columns:
  `| \`eval_score (message_id, judge, judge_version)\` | scoring one reply twice with the same judge version |`and`| \`eval_candidate.unanswered_question_id\` | two candidate cases for one answered question |`.
  Prettier will re-pad the columns.

### Step 4: Conditional docs entry

- `docs/conditional-docs.md`: under `## apps/guest-communication-agent`, directly after the
  `tenant-agent-offline-evals.md` entry (line 188) and before the `---`, add:
  ```
  - `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`
    - Conditions:
      - When changing the online eval sampler, scorer, caps or judges (`src/online-evals/`, `src/judges/`)
      - When changing `eval_score`, `eval_candidate`, `tenant.eval_consent` or the `eval_judge` purpose
      - When reading `eval:online-report` or exporting candidates with `eval:export-candidates`
  ```

### Step 5: Format and em-dash check

- Run `yarn prettier --write` on the six files. Then run `grep -n $'\u2014'` on them and expect no output.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `git diff origin/develop --name-only | grep -E 'app_docs|README|multi-tenant|conditional-docs'`: lists all six documentation files.
2. `grep -nP '\x{2014}' apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md apps/guest-communication-agent/README.md apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md supabase/app_docs/plan-limits-cost-tracking.md docs/design/multi-tenant.md docs/conditional-docs.md`: no output.
3. `yarn prettier --check .`
4. `yarn knip`
5. `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` (unchanged code, confirms the tree still passes the commit hook)

## Patch Scope

**Lines of code to change:** about 170 lines of Markdown (a new doc of about 130 lines, plus about 40 lines across five files); no code.
**Risk level:** low
**Testing required:** Documentation only. Run the prettier and em-dash checks, and do a manual read
of each documented fact against `src/online-evals/config.ts`, `sampler.ts`, `score-reply.ts`, the
migration and the CLIs.
