# Chore: remove the legacy WhatsApp and Telegram guest agent

## Metadata

issue_number: `281`
adw_id: `66e1e023`
issue_json: `{"number":281,"title":"chore: remove the legacy WhatsApp and Telegram guest agent","body":"## Why\n\nhost-issebya is going to a public demo deployment. The guest agent that hosts use is `src/tenant-agent`(web chat, knowledge base, quotes, bookings). The app still carries the older guest agent it was started from: a WhatsApp channel through Twilio and owner nudges through a Telegram router. Nothing in host-issebya uses that path, it needs secrets we will not configure in production, and it confuses readers of a public repo. Remove it.\n\n## Scope: remove\n\nIn`apps/guest-communication-agent`:\n\n- The legacy agent: `src/agent/**`and the`run-guest-turn`Inngest function (drop it from`src/app/api/inngest/route.ts`).\n- Routes: `src/app/api/webhook/whatsapp`, `src/app/api/owner-nudges`, `src/app/api/admin/pending-decisions`.\n- Libraries used only by that path: `src/lib/twilio.ts`, `src/lib/twilio-send.ts`, `src/lib/telegram-router.ts`, and any part of `src/lib/phone.ts`, `src/lib/conversations.ts`, `src/lib/db.ts`, `src/lib/auth.ts` that only the legacy path uses.\n- The legacy offline evals that load Braintrust prompts (`evals/golden-dataset.eval.ts`, `evals/prompt-injection.eval.ts`, `evals/executors.ts`, and `evals/evaluators.ts`/`evals/types.ts`if only they use them) and`scripts/braintrust-scorers`.\n- Dev tooling for the WhatsApp tunnel (`scripts/dev-adoption.ts`, the ngrok gateway parts of `scripts/dev.ts`) and the matching docs (`docs/twilio-whatsapp-sender-sop.md`, mentions in `packages/dev-stack`).\n- All tests of the removed code.\n- `.env.example`: remove `TWILIO__`, `TELEGRAM_ROUTER__`, `TEMPLATE_SID__`, `GUEST_COMMUNICATION_AGENT_API_KEY`and`NEXT_PUBLIC_SITE_URL`if nothing kept reads them. Remove`BRAINTRUST__`only if no kept code reads them (tracing in`src/lib/tracing.ts`may still use them as optional).\n- Update the app's`README.md`, `AGENTS.md`and`ENGINEERING.md`so they describe only what remains.\n- Drop npm dependencies that only the removed code used (for example`twilio`).\n\n## Scope: keep\n\n`src/tenant-agent`, `src/outbox`, `src/bookings`, `src/billing`, `src/connect`, `src/ical`, `src/online-evals`, `src/judges`, `src/analytics`, `evals/tenant-agent`, `evals/online`, `src/lib/openrouter.ts`, tracing and Sentry. If kept code imports something from `src/agent`(for example`MODEL`from`src/agent/run-model.ts`, used by `src/tenant-agent/reply-model.ts`), move it next to its user instead of keeping the folder.\n\n## Out of scope\n\n- No database migrations. Do not edit or drop tables. If a table is used only by the removed code, list it in the PR description for a later decision.\n- `apps/web`is unchanged unless it references the removed routes.\n\n## Acceptance\n\n-`git grep -niE \"twilio|whatsapp|telegram\"`over`apps/`and`packages/`returns nothing (docs history in`app_docs/`may keep old mentions).\n- Typecheck, lint, knip and all unit, component and integration tests pass.\n-`yarn workspace guest-communication-agent eval --help` (the tenant-agent eval CLI) still runs.\n- The Inngest route still registers every kept function.\n"}`

## Chore Description

`apps/guest-communication-agent` still carries the single-tenant agent it was started from: a WhatsApp channel through Twilio (`src/agent`, `/api/webhook/whatsapp`) with owner approvals relayed by a Telegram router (`/api/owner-nudges`, `/api/admin/pending-decisions`). Nothing in host-issebya uses it. Remove the code, its tests, Braintrust prompt evals, dev tunnel tooling, env variables, dependencies and docs. The tenant agent, outbox, bookings, billing, connect, iCal, online evals, judges, analytics, tracing and Sentry stay with unchanged behaviour.

Facts established while planning:

- **One kept file imports from `src/agent`:** `src/tenant-agent/reply-model.ts` takes `MODEL` (`deepseek/deepseek-v4-pro`) from `run-model.ts`. The value must not change: `evals/baseline.json` was recorded with it.
- **`src/lib` files that go completely:** `auth.ts`, `conversations.ts`, `db.ts`, `phone.ts`, `pending-owner-decisions.ts`, `telegram-router.ts`, `twilio.ts`, `twilio-send.ts`. No kept code imports any of them.
- **`src/lib/tracing.ts`:** kept code imports only `startTraceRoot`, `steppedSpan` and `TraceAnchor`. The rest is legacy-only, apart from the internals those three need.
- **`createClient` (anon) in `src/lib/supabase.ts`** is used only by the legacy property-question tool. `SUPABASE_ANON_KEY` stays: `src/tenant-agent/agent-db.ts` reads it, and `packages/dev-stack` requires it.
- **Every file in the app's `scripts/` is legacy.** Besides those the issue names, `ci-gate-evals.ts` and both `push-*-rows.ts` import the removed evals or types. `embed.ts` fills a `documents` table that no current migration creates, so `yarn embed` cannot work here. It and `knowledge-base/` (its only input) go too.
- **`braintrust` stays a dependency** although no kept code imports it: it is a required peer of `@braintrust/otel`, used by `src/instrumentation.ts`.
- **`yarn workspace guest-communication-agent eval --help` exits 2 today.** `--help` is an unknown option, so the CLI prints its usage. That is the baseline to preserve.
- **No current migration creates the legacy tables.** They exist only in `supabase/legacy-migrations/`, which is never applied. The current `guest_memory` table is a different, tenant-scoped one, and no kept agent code reads it (see Notes).
- `apps/web` does not reference the removed routes, so it is unchanged.

## Relevant Files

Use these files to resolve the chore:

**Read first**

- `AGENTS.md`, `.adw/project.md`, `docs/conditional-docs.md`: rules, commands and the docs index. All three also need edits.
- `apps/guest-communication-agent/AGENTS.md`, `ENGINEERING.md`, `README.md`: app conventions, and the docs to rewrite.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`, `tenant-agent-offline-evals.md`, `tenant-agent-online-evals.md`: source for the rewritten docs.
- `packages/dev-stack/AGENTS.md`, `packages/pricing/AGENTS.md`: rules of the two packages with small edits.

**Edit in `apps/guest-communication-agent`**

- `src/tenant-agent/reply-model.ts`, `tests/tenant-agent/reply-model.unit.test.ts`: own the model id.
- `src/app/api/inngest/route.ts`: drop `run-guest-turn`.
- `src/lib/tracing.ts`, `tests/lib/tracing.test.ts`, `src/lib/supabase.ts`: drop legacy-only helpers.
- `src/lib/openrouter.ts`, `src/lib/inngest.ts`, `src/instrumentation.ts`: comments that describe removed code.
- `src/app/layout.tsx`: title "GCA Recovery Admin" names the removed admin flow.
- `package.json`, `next.config.ts`, `vitest.config.ts`, `tsconfig.json`, `.gitignore`, `.env.example`: scripts, dependencies, config and comments.
- `app_docs/tenant-agent-availability-quote.md`: one mention of "the M1 agent".

**Edit elsewhere**

- `package.json`, `yarn.lock`, `knip.json`: root scripts, lockfile, dead-code config.
- `README.md`: the unit test file count.
- `docs/design/multi-tenant.md`: section 4 cites removed files as "today's code".
- `packages/pricing/README.md`, `packages/pricing/src/index.ts`: name the removed tool as a consumer.
- `packages/dev-stack/app_docs/one-command-local-dev.md`: mentions `yarn dev:whatsapp`.

**Delete**

- Listed in steps 3 to 5.

### New Files

- `apps/guest-communication-agent/tests/app/inngest-route.unit.test.ts`: pins the registered Inngest functions.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Move the model id next to its user

- In `src/tenant-agent/reply-model.ts`, remove the `@/agent/run-model` import and set `export const REPLY_MODEL = "deepseek/deepseek-v4-pro";`.
- Drop "(see run-model.ts)" from the `MAX_OUTPUT_TOKENS` comment; the sentence already states the fact.
- In `tests/tenant-agent/reply-model.unit.test.ts`, delete the `vi.mock("@/agent/run-model", ...)` line. The assertions use `REPLY_MODEL`, so they need no change.

### 2. Add the Inngest registration test, then drop the legacy function

- Create `tests/app/inngest-route.unit.test.ts`. Mock `inngest/next` with a hoisted `serve` that returns `GET`, `POST` and `PUT` stubs, import `@/app/api/inngest/route`, and read `functions` from the first `serve` call. This import and mock were tried while planning and load without other mocks.
- Compare the sorted function ids (`fn.id()`) with exactly these 19:
  `guest-reply`, `guest-reply-sweeper`, `reservation-sweeper`, `embed-kb-entry`, `kb-embedding-sweeper`, `outbox-worker`, `waiting-questions-reminder`, `kb-review-email`, `stripe-billing-event`, `stripe-connect-account`, `stripe-connect-event`, `stripe-booking-event`, `booking-hold-sweeper`, `booking-refund`, `booking-transfers`, `online-eval-sampler`, `online-eval-score`, `ical-scheduler`, `ical-feed-sync`.
- Run it with `yarn workspace guest-communication-agent vitest run tests/app/inngest-route.unit.test.ts`. It must fail, with `run-guest-turn` as the only extra id.
- In `src/app/api/inngest/route.ts`, remove the `runGuestTurnFunction` import and array entry, and reword the comment above `POST` ("where runAgentTurn's steps run") to say the functions' steps run and emit spans there. Run the test again: it must pass.

### 3. Delete the legacy agent, routes, libraries and their tests

Use `git rm -r`. Paths are relative to `apps/guest-communication-agent`.

- `src/agent`, `tests/agent`
- `src/app/api/webhook`, `src/app/api/owner-nudges`, `src/app/api/admin`, `tests/api`
- `src/lib/{auth,conversations,db,phone,pending-owner-decisions,telegram-router,twilio,twilio-send}.ts`
- `tests/lib/{conversations,db,telegram-router,twilio,twilio-send}.test.ts`

### 4. Delete the legacy evals and app scripts

- `evals/golden-dataset.eval.ts`, `evals/prompt-injection.eval.ts`, `evals/executors.ts`, `evals/evaluators.ts`, `evals/types.ts`, `tests/evals/evaluators.test.ts`.
- The whole `scripts/` directory and `tests/scripts/`.
- `knowledge-base/`.
- Keep `evals/baseline.json`, `evals/tenant-agent/`, `evals/online/` and `tests/evals/tenant-agent-suite.unit.test.ts`. They use their own `evals/tenant-agent/types.ts`.

### 5. Delete the root tunnel tooling and the sender SOP

- Delete `scripts/dev-webhook-gateway.ts`: both of its routes lead to removed or absent services.
- Delete `docs/twilio-whatsapp-sender-sop.md`.
- In root `package.json`, remove the `dev:whatsapp` and `dev:webhook-gateway` scripts.

### 6. Trim the shared libraries

- `src/lib/tracing.ts`:
  - Remove `withSpan`, `markSpanFailed`, `updateSpanIO`, `BRAINTRUST_API_BASE`, `recordBestEffortFailure`, the four `record*`/`consume*TraceAnchor` functions, their table constants, and the `createAdminClient` import.
  - Keep `startTraceRoot`, `steppedSpan`, `TraceAnchor`, `isValidTraceAnchor` (used by tests), `withTurnSpan`, `reportUntracedAnchor`, `stampTraceId` and `getTracer`. Un-export `withTurnSpan` and `reportUntracedAnchor`: only this file uses them now, and knip reports such exports.
  - Keep the landmine comments that still apply (per-call tracer, invalid anchor ids, replay safety, Braintrust attribute namespaces). Reword the parts that name removed files, tables or helpers. For "no explicit OK status", state the rule without `markSpanFailed`.
- `tests/lib/tracing.test.ts`: delete the "best-effort helpers" `describe` and what only it uses (Supabase mock, `insertMock`, `TEST_ANCHOR`, `testTracer` and the context manager if unused). Keep the "trace anchor validity" tests, and replace the span name `webhook.turn` with a neutral one.
- `src/lib/supabase.ts`: remove `createClient`; keep `createAdminClient`.

### 7. Fix comments and small strings in kept source

- `src/lib/openrouter.ts`: drop the mentions of `run-model.ts`, `evals/executors.ts`, `tool-calling.scorer.ts` and "the M1 agent". Keep the StreamLake and `require_parameters` landmines.
- `src/lib/inngest.ts`: replace the DBOS migration history with one or two lines on what the client is and why `INNGEST_DEV=1` is set for `dev`.
- `src/instrumentation.ts`: comments only, no logic change. Remove mentions of `src/agent`, the messaging webhook route, `TELEGRAM_ROUTER_API_URL`, `withSpan`, `recordBestEffortFailure`, `webhook.*` and `owner_nudges.*` span names, the `gca.phone` and `webhook.*` APL examples, and `migrate-prompts-to-braintrust.ts`. The only route that flushes is now `/api/inngest`.
- `src/app/layout.tsx`: set the title to "Guest Communication Agent".

### 8. Clean the app's config and env example

- `package.json`: rewrite `description` for the tenant agent and background jobs; remove the `dev:whatsapp` and `embed` scripts.
- `next.config.ts`: `transpilePackages: ["unit-names"]`. Keep `serverExternalPackages` as it is.
- `vitest.config.ts`: remove `NEXT_PUBLIC_SITE_URL` and the comment about `property-question.ts`. Keep the dummy `SUPABASE_*` values, with a short comment that tests never reach a real project through them.
- `tsconfig.json`: shorten the comment so it no longer names other apps.
- `.gitignore`: remove the `.bt/` and `docs/braintrust-online-eval-testing.md` entries and the reference to `scripts/verify-vercel-sandbox.ts`. Keep `.vercel` and `.env*.local`.
- `.env.example`:
  - Remove `TWILIO_*`, `TELEGRAM_ROUTER_*`, `TEMPLATE_SID_*`, `GUEST_COMMUNICATION_AGENT_API_KEY`, `NEXT_PUBLIC_SITE_URL` and `BRAINTRUST_API_URL` (only `updateSpanIO` read it), with their comments.
  - Keep `BRAINTRUST_API_KEY` and `BRAINTRUST_PROJECT_ID`, now described as optional tracing. Keep `BRAINTRUST_ENVIRONMENT_NAME` and `BRAINTRUST_ENVIRONMENT_TYPE`: the SDK reads them, not our code.
  - Correct the comments of the kept `SUPABASE_*`, `OPENROUTER_API_KEY` and `AXIOM_*` entries where they describe the old agent.
- Never read or edit a real `.env.development`. Leftover variables there are harmless.

### 9. Remove unused dependencies and update the dead-code config

- Run `yarn workspace guest-communication-agent remove @vercel/sandbox gpt-tokenizer pricing`. There is no `twilio` package to drop: the old code called its REST API with `fetch`.
- In `knip.json`, for this app: remove `scripts/**/*.ts` from `entry` and `project`. At the root: remove `ignoreBinaries`, whose only value is `ngrok`.
- Run `yarn knip`. The deleted gateway script was the only root use of `tsx`, so if knip reports root `tsx` as unused, run `yarn remove tsx` at the root; every workspace that runs `tsx` declares its own. If knip reports `braintrust`, keep it and add it to this app's `ignoreDependencies`, because it is a required peer. Fix any other unused export by deleting it, never by ignoring it.
- Run `yarn install --immutable` to prove the lockfile is in step.

### 10. Rewrite the app's docs

- `README.md`: describe the app as it is now: the tenant agent plus the Inngest functions for outbox emails, bookings, billing, Connect, iCal and online evals. Correct the stack line. Remove the messaging, tunnel and `yarn embed` parts. Keep the Vercel preview env, `yarn eval` and online eval sections.
- `AGENTS.md`: keep the `steppedSpan` rule, the named-function rule, the comment rules and the whole Integration tests section. Replace the per-tool tiers, which cite only removed files, with the pattern `src/tenant-agent/*-tool.ts` really follows; read `search-tool.ts`, `escalate-tool.ts` and `quote-tool.ts` first. Remove the signature example from the landmine list.
- `ENGINEERING.md`: rewrite around what remains and renumber.
  - Remove the sections on `missing_info`, summarization, `send_booking_link` approval, `run_code` and the Braintrust evals, the "Continuing a trace across a real pause" part, and the limitations that apply only to them.
  - Describe from the code: the `guest-reply` flow (load, tool loop, availability guard, save), durable steps and sweepers, offline and online evals, and observability (processors, `startTraceRoot`, `steppedSpan`, heartbeat, production checks).
  - Rewrite the database section: agent and tenant tokens under RLS through `agent-db.ts` and `kb-db.ts`, service role for the background jobs. The current text says isolation is application-only, which is false for the tenant agent.
  - Link to `app_docs/` for detail instead of repeating it. README links to section 8 for the production checks, so update that reference.
- `app_docs/tenant-agent-availability-quote.md`: drop "the M1 agent" from the sentence on the plain `openrouter` client.
- `app_docs/feature-4f43c209-*.md`, `feature-9e5b865a-*.md`, `feature-d7d0c40c-*.md`: keep as history (the issue allows it) and add one line under each title: "Historical: describes code removed in issue #281."

### 11. Update the repo-level docs and profile

- Root `AGENTS.md`, Ports: remove the `yarn dev:whatsapp` sentence and the 3010 gateway remark.
- `.adw/project.md`, same facts, headings and order untouched: remove `yarn dev:whatsapp` from Protected and the 3010 gateway sentence from Ports; change the app's health URL cell from "none (webhook service)" to "none (Inngest functions)"; reword the bullet that calls the app single-tenant code to refactor.
- `docs/conditional-docs.md`: remove the entries of the three historical docs and of `scripts/dev-webhook-gateway.ts`; reword the `ENGINEERING.md` conditions (no memory or human-in-the-loop gates); in the intro, drop the `docs/*-sop.md` remark, since no such file remains.
- `docs/design/multi-tenant.md`, section 4: add one sentence under the heading saying the table describes the original single-tenant code, removed in issue #281. Leave the table and the product decisions about future channels unchanged.
- `packages/pricing/README.md` and the header comment of `packages/pricing/src/index.ts`: remove the agent as a consumer and state that nothing in this repo imports the package now.
- `packages/dev-stack/app_docs/one-command-local-dev.md`: remove the `yarn dev:whatsapp` bullet.
- Root `README.md`: update the unit test file count in the quality table with `git ls-files | grep -E '\.test\.tsx?$' | grep -vE 'integration|\.dom\.' | wc -l`, run after `git add -A`. Expected 156: 184 today, 29 removed, 1 added.

### 12. Check for leftovers

- Run the two `git grep` commands from Validation Commands and fix every hit. For the second one, also fix comments that point to a deleted file.

### 13. Run the Validation Commands

- Run them all in order and fix any failure at its cause.
- Put the table list from Notes in the PR description.

## Test Coverage

- **New, unit (Vitest):** `tests/app/inngest-route.unit.test.ts`. It fails before this change because `run-guest-turn` is registered. Afterwards it catches a kept function dropped from the route, or a new one never registered; nothing checks that today.
- **Changed, unit:** `reply-model.unit.test.ts` loses its mock of the deleted module, and `tracing.test.ts` loses the cases of deleted helpers.
- **No other test needed:** the rest is deletion, config and documentation. Typecheck, build and knip prove that nothing kept depended on the removed code, and the existing tests cover the kept behaviour.
- **No E2E spec or screenshots:** the profile has no E2E suite and no user-visible page changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

Lint, typecheck, test and build run unfiltered because the change also touches the root manifest, `packages/pricing` and `packages/dev-stack`.

- `yarn install --immutable`: the lockfile matches the manifests.
- `yarn turbo run typecheck`: no kept file imports a removed module.
- `yarn turbo run lint`: lint rules pass.
- `yarn prettier --check .`: formatting, docs included.
- `yarn knip`: no unused file, export or dependency is left behind.
- `yarn check:em-dash`: house rule. It scans tracked files only, so stage new files first.
- `yarn supabase start`: brings up the local stack so the integration tests run instead of skipping. It is idempotent and local only.
- `yarn turbo run test`: all unit, component and integration tests. Check in the output that the agent's `*.integration.test.ts` files ran. If they skipped over the signing key `kid`, report it; do not restart a stack another run may be using.
- `yarn turbo run build`: the Next.js build passes with the routes and `transpilePackages` entry gone.
- `yarn workspace guest-communication-agent eval --help 2>&1 | grep "Usage: eval"`: the eval CLI still loads and prints its usage. The CLI itself exits 2, as before, so check the text. Never run the eval without `--help`: it costs money.
- `! git grep -niE "twilio|whatsapp|telegram" -- apps packages ':!apps/*/app_docs' ':!packages/*/app_docs'`: the issue's acceptance check; prints nothing.
- `! git grep -nE "@/agent/|src/agent/|run-guest-turn|run-model|owner-nudges|pending-decisions|dev-webhook-gateway|dev:whatsapp|ngrok|NEXT_PUBLIC_SITE_URL" -- . ':!specs' ':!supabase/legacy-migrations' ':!apps/*/app_docs' ':!docs/design'`: no dangling reference to removed code; prints nothing.

The pgTAP commands (`yarn supabase db reset`, `yarn supabase test db`) are not required by this diff, since nothing under `supabase/` changes. If the test phase runs them anyway, they must pass unchanged.

## Notes

- **For the PR description, tables used only by the removed code:** `whatsapp_conversations`, `whatsapp_messages`, `guest_memory_folds`, `pending_owner_decisions`, `missing_info_trace_anchors`, `approval_gate_trace_anchors`, `documents` (with `match_documents`), and the old phone-keyed `guest_memory`. All exist only in `supabase/legacy-migrations/`, so there is nothing to drop in the current schema. The current tenant-scoped `guest_memory` has no reader in the agent app and may deserve a later decision.
- **Beyond the issue's list, for the reviewer:** `scripts/embed.ts`, `knowledge-base/`, `ci-gate-evals.ts`, both `push-*-rows.ts`, `pending-owner-decisions.ts` and the root gateway script are removed because they only serve the legacy path or can no longer work.
- **`packages/pricing` is left with no consumer.** The issue does not ask to delete it, so this plan only corrects its docs. Mention it in the PR as a follow-up.
- **Out of scope:** `supabase/` (the `[auth.sms.twilio]` block in `config.toml` is stock Supabase config), migrations, `apps/web`, and unrelated old entries in `turbo.json`.
- **Commits:** Conventional Commits with no `Co-Authored-By` or "Generated with" lines. lefthook runs on every commit; never pass `--no-verify`.
- Never start a dev server in this run.
