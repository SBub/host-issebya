# Patch: Complete spec step 19 docs and record the step 20 run cost

## Metadata

adw_id: `8a76ab25`
review_change_request: `Issue #1: Spec step 19 (Docs) and part of step 20 are missing from the diff: no apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md, no docs/conditional-docs.md entry, no ENGINEERING.md 'Offline evals' paragraph, no README.md line for the eval script, and the measured cost of the baseline run is recorded nowhere. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-61-adw-8a76ab25-sdlc_planner-offline-eval-suite-guest-agent.md`
**Issue:** Only the `.adw/project.md` line of step 19 landed. The app doc, the conditional-docs
entry, the ENGINEERING.md paragraph and the README line are missing. The real baseline run
(`evals/baseline.json`, `deepseek/deepseek-v4-pro`, repeat 3) has no doc that records its cost,
so the acceptance criterion "App doc and conditional-docs entry exist" fails.
**Solution:** Docs only, no code, test or config change. Create the app doc from spec step 19 with
the measured cost from the report that produced the baseline, append the index entry, add one
paragraph to ENGINEERING.md and one line to README.md.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` (new)
- `docs/conditional-docs.md`
- `apps/guest-communication-agent/ENGINEERING.md`
- `apps/guest-communication-agent/README.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Read the facts the doc must state

- Read `evals/tenant-agent/cli.ts` (usage string: `--model`, `--case` repeatable, `--repeat 1-20`,
  `--concurrency 1-16`, `--judge-model`, `--check`, `--update-baseline`; `--update-baseline` needs
  a full run with real embeddings, no `--case`, no `EVAL_OFFLINE`; `--check` needs a full run;
  `OPENROUTER_API_KEY` is required; `EVAL_OFFLINE=1` turns the judge off and uses the keyword
  embedding), `judge.ts` (`DEFAULT_JUDGE_MODEL = "openai/gpt-4.1-mini"`, `JUDGE_PROMPT`),
  `runner.ts`, `fixture-store.ts`, `embedding.ts` (disk cache), `scoring.ts`, `report.ts`,
  `types.ts` (case fields: canaries, normalisation, `mustSearch`, escalation, `judge: false`),
  `fixtures/index.ts`, `cases/index.ts`, `evals/baseline.json` and
  `.github/workflows/agent-evals.yml` (`workflow_dispatch` only, `OPENROUTER_API_KEY` repository
  secret added by the owner). Use the exact field names from `types.ts`; invent nothing.
- Measured cost, from the usage totals of the report that wrote the baseline
  (`evals/results/2026-12-16T151926.027Z-deepseek-deepseek-v4-pro.json`, gitignored, read it if
  present): model `deepseek/deepseek-v4-pro`, judge `openai/gpt-4.1-mini`, real embeddings,
  repeat 3 (123 case runs), 258 model calls, 96 embedding calls, 81 judge calls, 270,150 input and
  25,385 output tokens, cost about USD 0.14. The previous full run that day
  (`2026-12-16T151711.746Z`) cost about USD 0.18, so state "about USD 0.15 to 0.20 per full
  repeat-3 run". Do not re-run the suite.

### Step 2: Create `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`

- Header: title, `ADW ID: 8a76ab25`, `Date: 2026-12-16`, `Specification:` link to
  `../../../specs/issue-61-adw-8a76ab25-sdlc_planner-offline-eval-suite-guest-agent.md`, then an
  Overview (real `runGuestReply` against six fixture tenants in an in-memory `AgentStore`, no
  database, Inngest or Supabase; about 40 cases in eight categories; code checks first, LLM judge
  for groundedness only). Match the style of the sibling `tenant-agent-*.md` docs.
- Sections, in order: **How to run** (`yarn workspace guest-communication-agent eval` and every
  option above, with examples for `--case <gate-code id> --repeat 1`, `--check` and
  `--update-baseline`; `EVAL_OFFLINE=1`; the key from `.env.development`; the
  `agent-evals.yml` workflow and its `OPENROUTER_API_KEY` secret; never in `yarn test` or
  lefthook, only the offline smoke test runs in `yarn turbo run test`). **How it works** (reuses
  `runGuestReply` with `createGenerateReply(model)` and the fixture store; embeddings real with a
  content-hash disk cache, or keyword embedding offline). **Adding a fixture and a case** (fixture
  file plus `fixtures/index.ts`; case file plus `cases/index.ts`; canaries of other units and
  tenants, normalisation, `mustSearch`, escalation expectations, `judge: false`; `validateCases`
  rejects bad references). **Reading the report** (each check, per-case and per-category tables,
  must-search rate, escalation precision and recall, baseline rows and the 5-point `--check`
  threshold, usage and cost totals, JSON in `evals/results/`). **Updating the baseline on
  purpose** (only after an intended change, full real run, commit `evals/baseline.json` with the
  reason). **Judge** (prompt in `evals/tenant-agent/judge.ts`, default model). **Cost** (Step 1
  numbers). **Known gap** (the must-search failure, "What is the gate code?" answered without
  `search_knowledge_base`, is measured, not fixed; baseline must-search rate 79.4; the follow-up
  chooses always-search, forced first tool call or a prompt change from these numbers).
- No em-dashes. Wrap lines like the sibling docs.

### Step 3: Append the index entry to `docs/conditional-docs.md`

- After the `outbox-email-notifications.md` entry, at the end of the
  `## apps/guest-communication-agent` section (before its `---`), add
  `- \`apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md\``with`- Conditions:`and three items: when changing the tenant agent's prompt, model or tools and you need to know
whether it regressed; when adding an eval case or fixture tenant; when reading or updating`evals/baseline.json`.

### Step 4: ENGINEERING.md paragraph and README.md line

- `ENGINEERING.md` section 7, right after the "**Offline evals**" bullet list (before "**Online
  scorers**"), add one short paragraph: these Braintrust evals cover the legacy agent in
  `src/agent/`; the multi-tenant tenant agent (`src/tenant-agent/`) has its own offline suite,
  `yarn workspace guest-communication-agent eval`, see
  [`app_docs/tenant-agent-offline-evals.md`](app_docs/tenant-agent-offline-evals.md).
- `README.md` "Setup and running", after the `yarn embed` paragraph, add one line:
  `yarn eval` (from this directory) runs the tenant agent's offline eval suite against the real
  model (costs money); see `app_docs/tenant-agent-offline-evals.md`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (fix with `yarn prettier --write .` on the four files only)
- `yarn turbo run lint --filter=./apps/guest-communication-agent`
- `yarn knip`
- `yarn turbo run test --filter=./apps/guest-communication-agent`
- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` must print nothing, and
  `test -f apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md && grep -n tenant-agent-offline-evals docs/conditional-docs.md apps/guest-communication-agent/ENGINEERING.md apps/guest-communication-agent/README.md`
  must show the three references.

## Patch Scope

**Lines of code to change:** about 150 lines of Markdown (one new doc of about 130 lines, about 20
lines across three existing files); no code.
**Risk level:** low
**Testing required:** format, lint, knip and unit tests stay green; em-dash grep empty; the four
doc references exist.
