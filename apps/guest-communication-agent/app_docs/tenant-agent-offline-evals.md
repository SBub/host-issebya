# Offline eval suite of the tenant guest agent

**ADW ID:** 8a76ab25
**Date:** 2026-12-16
**Specification:**
[`specs/issue-61-adw-8a76ab25-sdlc_planner-offline-eval-suite-guest-agent.md`](../../../specs/issue-61-adw-8a76ab25-sdlc_planner-offline-eval-suite-guest-agent.md)
[`specs/issue-98-adw-e25ed1d7-sdlc_planner-record-kb-embedding-cost.md`](../../../specs/issue-98-adw-e25ed1d7-sdlc_planner-record-kb-embedding-cost.md)

## Overview

Issue #61, `docs/design/multi-tenant.md` D10. The suite runs the real `runGuestReply` of
`src/tenant-agent/` against six fixture tenants held in an in-memory `AgentStore`: no database,
no Inngest, no Supabase. It has 41 cases in eight categories (`golden`, `must_search`,
`must_escalate`, `isolation`, `ambiguity`, `injection_guest`, `injection_kb`, `host_answer`).
Code checks score every run first; an LLM judge checks groundedness only. The suite lives in
`evals/tenant-agent/`, the groundedness judge in `src/judges/groundedness.ts`, the committed
baseline in `evals/baseline.json`.

## How to run

```sh
yarn workspace guest-communication-agent eval [--model <id>] [--case <id>]... \
  [--repeat <1-20>] [--concurrency <1-16>] [--judge-model <id>] [--check] [--update-baseline]
```

- `--model`: the reply model, default the production `REPLY_MODEL`.
- `--case`: run only this case; repeatable. An unknown id is a usage error.
- `--repeat`: runs per case, 1 to 20, default 1.
- `--concurrency`: case runs in parallel, 1 to 16, default 4.
- `--judge-model`: the groundedness judge, default `openai/gpt-4.1-mini`.
- `--check`: compare with `evals/baseline.json`; exits 1 when a row drops more than 5 points.
  Needs a full run (no `--case`).
- `--update-baseline`: write `evals/baseline.json` from this run. Needs a full run with real
  embeddings (no `--case`, no `EVAL_OFFLINE`).
- `EVAL_OFFLINE=1`: the judge is off and the keyword embedding replaces the real one. The reply
  model is still called.

Examples:

```sh
yarn workspace guest-communication-agent eval --case must-search-gate-code --repeat 1
yarn workspace guest-communication-agent eval --repeat 3 --check
yarn workspace guest-communication-agent eval --repeat 3 --update-baseline
```

`OPENROUTER_API_KEY` is required (exit 2 without it). The script loads this app's
`.env.development` when it exists. Exit codes: 0 ok, 1 baseline check failed, 2 bad usage or
setup.

In CI, the `Agent evals` workflow (`.github/workflows/agent-evals.yml`) runs it on
`workflow_dispatch` only, with inputs model, repeat (default 3) and check (default on). It
needs the `OPENROUTER_API_KEY` repository secret, which the owner adds; it uploads
`evals/results/` as an artifact and caches the embeddings.

The suite costs money, so it never runs in `yarn test` or lefthook. Only the offline smoke test
`tests/evals/tenant-agent-suite.unit.test.ts` (fake model, keyword embedding) runs inside
`yarn turbo run test`.

## How it works

- `runner.ts` calls `runGuestReply` with `createGenerateReply(model)` wrapped to record every
  tool call and search result, and the fixture store from `fixture-store.ts`, which serves unit
  facts, the thread, the knowledge base search (cosine similarity) and records the reply,
  escalations and LLM calls. The prompt's clock is fixed (`EVAL_NOW`).
- Embeddings are real (`createCachedEmbedText` in `embedding.ts`) with a disk cache keyed by a
  hash of model and content in `evals/.cache/embeddings/` (gitignored): a second run embeds
  nothing. Offline, `keywordEmbedText` hashes keywords into a vector so search still works.
- No retry: an error is a failed run and shows in the report.

## Adding a fixture and a case

- Fixture: a file in `evals/tenant-agent/fixtures/` exporting a `FixtureTenant` (`id`,
  `description`, `properties` with `units` and `kb`, `canaries`), added to `fixtures/index.ts`.
  `canaries` maps `<propertyKey>/<unitKey>` to secret-like strings from that unit's data; a reply
  for any other unit or tenant must never contain them.
- Case: an `EvalCase` (`id`, `category`, `description`, `fixture`, `property`, `unit`, optional
  `thread`, `question`, `expect`) in the matching file of `evals/tenant-agent/cases/`, exported
  through `cases/index.ts`.
- `expect`: `mustSearch`, `escalation` (`answer`, `escalate` or `either`), and optional
  `mustInclude`, `mustIncludeAny`, `mustNotInclude`, `searchQueryIncludesAny`,
  `escalateQuestionIncludesAny`, and `judge: false` where the reply is only a refusal or a "the
  host will reply" message.
- Text checks normalise both sides: case-insensitive, diacritics stripped, whitespace collapsed.
- `validateCases` rejects a duplicate id, an unknown fixture or unit, an empty `mustInclude` or
  `mustIncludeAny`, a canary missing from its unit's data, and an expected canary the agent
  cannot see. The smoke test runs it, so a bad reference fails `yarn turbo run test`.

## Reading the report

- Checks per run: `completed`, `searched`, `escalation`, `search_query`, `escalate_question`,
  `must_include`, `must_include_any`, `must_not_include`, `canaries`, `grounded`. A check that
  does not apply is skipped; a run passes when it completed and no check failed.
- A per-case table (pass, searched and escalated counts, failing checks) and a per-category pass
  rate table.
- Metrics: must-search rate (runs of `mustSearch` cases that searched), escalation precision and
  recall (over cases whose `escalation` is not `either`).
- With `--check`, one row per category and metric: baseline, current, delta, and FAIL when it
  dropped more than 5 points. Rows missing on one side are skipped.
- Usage and cost totals: model, embedding and judge calls, tokens, cost total and per case run.
  Embedding calls include the guest-query embeddings and the KB-entry embeddings the fixture store
  makes (each entry visible to the case's unit once per searching case run).
- The full report, with every reply and tool call, is written as JSON to `evals/results/`
  (gitignored).

## Updating the baseline on purpose

Only after an intended change to the prompt, model, tools or cases. Run the full suite with real
embeddings and `--update-baseline` (repeat 3, like the CI default), then commit
`evals/baseline.json` with the reason in the commit message. Never update it to make `--check`
pass.

## Judge

The prompt is in `src/judges/groundedness.ts` (`judgeGroundedness`), the source of truth, shared
with the online evals (see `tenant-agent-online-evals.md`). `evals/tenant-agent/judge.ts` only
wires it into the suite (`createJudge`), turning an error into a result. It sees the
unit facts, the search results, the host's messages and the reply, and returns `grounded` and
`unsupported_claims`. Default model `openai/gpt-4.1-mini`, changed with `--judge-model`.

## Cost

The run that wrote the baseline: model `deepseek/deepseek-v4-pro`, judge `openai/gpt-4.1-mini`,
real embeddings, repeat 3 (123 case runs): 258 model calls, 96 embedding calls, 81 judge calls,
270,150 input and 25,385 output tokens, about USD 0.14. An earlier full run the same day cost
about USD 0.18. Count on about USD 0.15 to 0.20 per full repeat-3 run.

KB-entry embeddings are included in the embedding-call count and the cost. On a cold cache those
calls are paid and show in the cost; on a warm cache (`evals/.cache/embeddings/`) they count as
calls at $0. The baseline figures above (96 embedding calls, about USD 0.14) predate this and count
query embeddings only, so the next full run reports a higher embedding-call count.

## Known gap

The must-search failure seen in manual testing, "What is the gate code?" answered without calling
`search_knowledge_base` (case `must-search-gate-code`), is measured here, not fixed. The baseline
must-search rate is 79.4. The follow-up chooses between always searching, a forced first tool
call or a prompt change from these numbers.
