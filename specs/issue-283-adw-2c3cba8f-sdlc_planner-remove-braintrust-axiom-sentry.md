# Chore: Remove Braintrust, Axiom and Sentry

## Metadata

issue_number: `283`
adw_id: `2c3cba8f`
issue_json: `{"body":"Blocked by #281\n\n## Why\n\nProduct decision (2026-12-23): all metrics and observability for host-issebya live in PostHog, one tool. Braintrust, Axiom and Sentry are optional integrations that we will not configure in production. Keeping their code, dependencies and env vars makes the repo look like it depends on four observability vendors. Remove them.\n\n## Scope: remove\n\nIn `apps/guest-communication-agent`(after #281 has removed the legacy agent):\n\n- Braintrust: the span processor and trace enrichment in`src/lib/tracing.ts`and`src/instrumentation.ts`, the `braintrust._`span attributes in`src/tenant-agent/guest-reply.ts`, `scripts/braintrust-scorers/`, `scripts/ci-gate-evals.ts`, `scripts/push-ai-disclosure-rows.ts`, `scripts/push-date-resolution-rows.ts`, and anything else left that imports `braintrust`.\n- Axiom: the second OTel span processor in `src/instrumentation.ts`.\n- Sentry: `Sentry.init`in`src/instrumentation.ts`and`withSentryConfig`in`next.config.ts`.\n- If no exporter is left, remove the OpenTelemetry provider setup too, and `DEBUG_TRACING`with it. Keep`flushTracing`only if something still needs it; otherwise remove it from`src/app/api/inngest/route.ts`.\n- Remove the npm dependencies that only these used (`braintrust`, `@sentry/nextjs`, Axiom/OTel exporter packages).\n- `.env.example`: remove `BRAINTRUST__`, `AXIOM__`, `SENTRY__`, `DEBUG_TRACING`.\n- Update tests and the app's README/AGENTS/ENGINEERING docs.\n\n## Keep\n\n- The LLM cost and token numbers we store in our own database (for example `openRouterCostUsd`in`src/lib/openrouter.ts`and what the reply and judge code write to tables).\n- The offline eval CLI in`evals/tenant-agent` and the online evals (`src/online-evals`, `eval_score`), which store results in Postgres and do not use Braintrust.\n- `.github/workflows/agent-evals.yml`.\n\n## Out of scope\n\n- Sending LLM generations or server errors to PostHog. That is a separate, designed feature later.\n- No database migrations.\n\n## Acceptance\n\n- `git grep -niE \"braintrust|axiom|sentry\"`over`apps/`and`packages/`returns nothing outside`app_docs/`.\n- Typecheck, lint, knip and all tests pass. `next build`of the agent app passes without any of the removed env vars.\n-`yarn workspace guest-communication-agent eval --help` still runs.\n","number":283,"title":"Remove Braintrust, Axiom and Sentry: PostHog is the one observability tool"}`

## Chore Description

PostHog is the one observability tool. Remove Braintrust, Axiom and Sentry from `apps/guest-communication-agent`: code, dependencies, env variables, tests and docs. No replacement is added, and no database change is made.

Facts established while planning:

- **Issue #281 is on the base branch.** It already deleted the app's whole `scripts/` directory, so the `scripts/*` items in the issue need no work.
- **No exporter is left, so OpenTelemetry goes completely.** `DEBUG_TRACING`, the provider, `flushTracing` and the heartbeat all go.
- **`src/lib/tracing.ts` goes too.** Without a provider every span is a no-op, and `startTraceRoot` would log `invalid trace anchor` on every run. `steppedSpan(step, id, anchor, name, attrs, fn)` becomes `step.run(id, fn)`.
- **No casts are needed.** A probe compiled with `tsc` showed `step.run` returns types assignable to `CheckResult`, `ReserveResult`, `ReplyContext`, `GeneratedReply`, `SearchOutcome`, `JudgeInputs` and the judge verdict.
- **Step ids are the durability contract.** Every id stays the same except `start-trace`, which is removed. The function bodies keep their order and results.
- **`src/instrumentation.ts` stays**, because `register()` also runs `assertEmailEnv()`, the production boot check for email.
- **Production currently refuses to boot without `AXIOM_TOKEN` and `AXIOM_DATASET`.** That check goes.
- **`eval --help` exits 2 today.** `--help` is an unknown option, so the CLI prints its usage. That is the baseline to preserve.
- `turbo.json` lists `SENTRY_AUTH_TOKEN` in the build env.

## Relevant Files

Use these files to resolve the chore:

**Read first**

- `AGENTS.md`, `.adw/project.md`, `docs/conditional-docs.md`: rules, commands, docs index.
- `apps/guest-communication-agent/AGENTS.md`, `README.md`, `ENGINEERING.md`: app conventions, and docs to edit.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`, `tenant-agent-availability-quote.md`, `tenant-agent-offline-evals.md`: the flows whose steps are touched.

**Edit in `apps/guest-communication-agent`**

- `src/instrumentation.ts`: reduce to the email boot check.
- `src/app/api/inngest/route.ts`: drop `flushTracing` and `after`.
- `next.config.ts`: drop `withSentryConfig` and `serverExternalPackages`.
- `src/tenant-agent/guest-reply.ts`, `embed-kb-entry.ts`, `search-tool.ts`, `availability-tool.ts`, `quote-tool.ts`, `escalate-tool.ts`, `src/online-evals/score-reply.ts`: the callers of the span helpers.
- `src/tenant-agent/agent-token.ts`: a comment mentions spans.
- `evals/tenant-agent/cli.ts`: calls `installEvalTracer`.
- `package.json`, `.env.example`: dependencies and env variables.
- `tests/tenant-agent/{guest-reply,embed-kb-entry,search-tool,availability-tool,quote-tool,escalate-tool}.unit.test.ts`, `tests/evals/tenant-agent-suite.unit.test.ts`: tracer setup, anchors, step lists.
- `README.md`, `ENGINEERING.md`, `AGENTS.md`, and the `app_docs/` files named in step 7.

**Edit elsewhere**

- `yarn.lock`, `turbo.json`, root `README.md` (unit test file count), `docs/conditional-docs.md`, `docs/design/multi-tenant.md`, `docs/design/observability-map.md`.

**Delete**

- `apps/guest-communication-agent/src/lib/tracing.ts`
- `apps/guest-communication-agent/tests/lib/tracing.test.ts`
- `apps/guest-communication-agent/evals/tenant-agent/eval-tracer.ts`

### New Files

- `apps/guest-communication-agent/tests/instrumentation.unit.test.ts`: the production boot check.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Replace the span helpers with plain steps

In `guest-reply.ts`, `embed-kb-entry.ts`, `score-reply.ts` and the four `*-tool.ts` files:

- Replace each `steppedSpan(step, id, traceAnchor, name, attributes, fn)` with `step.run(id, fn)`. Keep the id and the named function.
- Delete the `start-trace` steps and the `traceAnchor` variables.
- Delete the `Span` and `@/lib/tracing` imports, the `span` parameters and every `span.setAttribute(...)`, including `braintrust.output`.
- Delete the `attributes` objects. They fed only spans.
- Remove `traceAnchor` and `attributes` from the four `Run*Params` interfaces, their destructuring and every call in `guest-reply.ts`, including the guard's own `runCheckAvailability` call.
- Keep all control flow. In `quote-tool.ts`, `stale`, `bookable` and `horizon` are still used. In `escalate-tool.ts`, await `deps.store.escalate(...)` without keeping its result. In `availability-tool.ts`, the `if (result.ok)` block that only set attributes goes.
- In `guest-reply.ts`, delete `guardSpanValue` and its comment. Keep `warnUnstructured` and `warnInvalidStructured`, and reword the comment above `modelStep` so it describes only the log.
- Reword the "one steppedSpan" comments in the tool files to "one step", and the comment in `agent-token.ts` to "Never log one or return it from an Inngest step".

### 2. Reduce the boot hook, route and Next config

- `src/instrumentation.ts`: keep only `register()`. It returns unless `NEXT_RUNTIME` is `nodejs`, then imports `assertEmailEnv` from `@/outbox/providers` dynamically and calls it. Keep the import dynamic, because the edge runtime must not load `nodemailer`. The `globalThis` guard goes: the check is safe to repeat.
- `src/app/api/inngest/route.ts`: export `{ GET, POST, PUT }` straight from `serve(...)`. Remove the `after` and `flushTracing` imports, the `POST` wrapper and its comment.
- `next.config.ts`: export `nextConfig` directly. Remove the Sentry import, its comment block, and `serverExternalPackages` with its comment. Keep `turbopack.root` and `transpilePackages`.

### 3. Delete the tracing files

- Delete the three files listed under Delete.
- `evals/tenant-agent/cli.ts`: remove the import and the `installEvalTracer()` call.

### 4. Remove dependencies and env variables

- Run `yarn workspace guest-communication-agent remove braintrust @braintrust/otel @sentry/nextjs @opentelemetry/api @opentelemetry/context-async-hooks @opentelemetry/core @opentelemetry/exporter-trace-otlp-http @opentelemetry/resources @opentelemetry/sdk-trace-base @opentelemetry/semantic-conventions`.
- `@opentelemetry/*` entries may stay in `yarn.lock`, because `ai` and `inngest` depend on some of them.
- `.env.example`: remove the Braintrust, Axiom, Sentry and `DEBUG_TRACING` blocks with their comments. Keep the PostHog block.
- `turbo.json`: remove `SENTRY_AUTH_TOKEN` from `build.env`.
- Do not edit any `.env.development` file.

### 5. Update the existing tests

- `guest-reply.unit.test.ts`:
  - Remove the OpenTelemetry imports, `spanExporter` and the provider setup.
  - Remove `start-trace` from the four expected step lists.
  - Delete the `guardSpanValue` describe and the "regenerated reply's span value (issue #228)" describe. The test "logs a regenerated reply without structured data once and holds it" already covers the behaviour.
  - In "holds a reply with 11 claims", remove only the span lines. Keep the log and hold assertions.
- `embed-kb-entry.unit.test.ts`: expect `["lookup-tenant", "embed", "save"]`.
- The four tool tests: drop the `traceAnchor` constant and the `traceAnchor` and `attributes` arguments.
- `tenant-agent-suite.unit.test.ts`: remove the import and all six `installEvalTracer()` calls.

### 6. Add the boot check test

Create `tests/instrumentation.unit.test.ts` with `vi.stubEnv`, unstubbing after each test:

- With `NEXT_RUNTIME=nodejs`, `NODE_ENV=production` and a full Resend config (the values used in `tests/outbox/providers.unit.test.ts`), `register()` resolves with no other vendor variable set. This fails before the change.
- With the same env but `EMAIL_PROVIDER` empty, `register()` rejects.
- With `NEXT_RUNTIME=edge` and no email config, `register()` resolves.

Do not name the removed vendors in this file, or the acceptance grep fails.

Then update the unit test count in the root `README.md` from 156 to 157, after confirming it with `git ls-files apps packages | grep -cE "\.unit\.test\.ts$"` once the new file is staged.

### 7. Update the docs

- App `README.md`: the stack line lists PostHog for product analytics and no tracing or error vendor. The preview paragraph drops the Axiom config and keeps the four email variables.
- App `ENGINEERING.md` section 6: replace the provider, spans and heartbeat text with what is true now: Inngest run history and step results, logs, `llm_call` cost and token rows, `eval_score`, and PostHog product events. State that LLM generations and server errors are not sent to PostHog yet. Keep the production email check and the note that previews count as production.
- App `AGENTS.md`:
  - Rename "Tracing/durability plumbing" to "Durability plumbing" and drop the `steppedSpan` rule.
  - Restate the tool tiers with one `step.run` around the whole tool. Keep the rule against nesting steps, the named-function rule and the input validation rule.
  - In "Comments", drop the Braintrust and `steppedSpan` examples.
- `app_docs/` (these describe current code, so stale lines must go):
  - `tenant-agent-guest-reply.md`: the `start-trace` step, and "never put on a span".
  - `tenant-agent-escalate-to-host.md`: the "Tier and idempotency" section.
  - `tenant-agent-other-unit-secrets.md`: the `secret-check` step, "the span attributes", and the `braintrust.output` limitation. The raw text is still in the model-call step output.
  - `tenant-agent-availability-quote.md`: the `gca.availability_guard` and `invalid_structured` span mentions. The decision is in the `availability-guard` step result.
  - `tenant-agent-kb-search.md`: `db.match_count`, `db.private_match_count` and "put on a span".
  - Leave `feature-4f43c209-*` and `feature-d7d0c40c-*` alone. They are history of removed code.
- `docs/conditional-docs.md`: the `ENGINEERING.md` condition becomes "When changing observability, `src/instrumentation.ts` or the production boot checks". Check the availability guard entry for span wording.
- `docs/design/multi-tenant.md`: replace the "`tenant_id` on every trace span (Braintrust, Axiom)" bullet with `llm_call` as the source of cost and latency per tenant.
- `docs/design/observability-map.md`: replace each Axiom, Braintrust and "traces" source with one that exists: Vercel, `created_at` differences in `message`, `llm_call`, `evals/baseline.json` and the `Agent evals` report, or `eval_score`. Where nothing measures a signal now, such as time to first token, write "not measured yet".
- Leave `specs/` and `supabase/legacy-migrations/` alone.

### 8. Validate

- Run every command under `Validation Commands`.

## Test Coverage

- **New, unit (`tests/instrumentation.unit.test.ts`):** production boots without the removed variables, and still refuses to boot without the email config. Nothing tests `register()` today.
- **Updated, unit (`guest-reply`, `embed-kb-entry`):** the exact step lists catch a renamed, lost or leftover step.
- **Existing, unit:** the tool, score-reply, eval suite and Inngest route tests catch a behaviour change in the rewritten callers.
- **Removed:** `tests/lib/tracing.test.ts` and the span assertions, because the code they cover is deleted.
- No integration, pgTAP or component test is needed: no database, tenant rule or UI changes. No screenshots are needed either.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn install --immutable`: the lockfile matches the manifests.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent`: no leftover `span`, anchor or import.
- `yarn turbo run lint --filter=./apps/guest-communication-agent`: no unused variables.
- `yarn prettier --check .`: format.
- `yarn knip`: no unused file, export or dependency.
- `yarn check:em-dash`: house rule on tracked files. Stage new files first.
- `yarn turbo run test --filter=./apps/guest-communication-agent`: unit tests, and integration tests when the local stack runs.
- `env -u SENTRY_AUTH_TOKEN yarn turbo run build --filter=./apps/guest-communication-agent --force`: `next build` passes without the removed variables. If the worktree's `.env.development` still sets some, that does not matter: no code reads them.
- `yarn turbo run typecheck`, `yarn turbo run lint`, `yarn turbo run test` and `yarn turbo run build`: `turbo.json` and the lockfile are shared by every workspace.
- `! git grep -niE "braintrust|axiom|sentry" -- apps packages ':!**/app_docs/**'`: the acceptance grep. It must print nothing.
- `! git grep -nE "opentelemetry|steppedSpan|startTraceRoot|traceAnchor|flushTracing|DEBUG_TRACING|start-trace" -- apps packages ':!**/app_docs/**'`: no tracing remains. It must print nothing.
- `yarn workspace guest-communication-agent eval --help 2>&1 | grep "Usage: eval"`: the eval CLI still loads and prints its usage. The CLI itself exits 2, as before.

## Notes

- **Removing the span helpers goes one step past the literal scope.** The issue names the provider setup and trace enrichment. Keeping the helpers would leave no-op code, an OpenTelemetry dependency and an error log on every run. The later PostHog feature can wrap the same `step.run` calls.
- **Runs in flight during the deploy:** a stored `start-trace` result is no longer read. All other step ids match, so finished steps are reused.
- **Signals that existed only on spans are lost:** quota used, match counts and quote totals. Withheld and unstructured replies are still logged, and the guard decision is still in its step result.
- **Manual follow-up for the owner:** delete `BRAINTRUST_*`, `AXIOM_*`, `SENTRY_*` and `DEBUG_TRACING` from Vercel and from local `.env.development` files. Leftover values are harmless.
- Commit scope is `guest-communication-agent`, or none if one commit also covers root files and `docs/`. No `Co-Authored-By` trailer.
