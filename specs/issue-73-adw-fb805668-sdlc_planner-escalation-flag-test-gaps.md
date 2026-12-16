# Chore: escalation flag bug and test coverage gaps (CI integration gate, web test cleanup, DOM tests)

## Metadata

issue_number: `73`
adw_id: `fb805668`
issue_json: `{"number":73,"title":"tech debt: escalation flag bug and test coverage gaps (CI integration gate, web test cleanup, DOM tests)","body":"(see the issue: ten numbered tasks covering the escalation flag fix, web integration test cleanup, the truncated-version check, a DOM test environment for apps/web, DOM tests for Reload and the live inbox, a CI integration job, fail-instead-of-skip flags and an agent AGENTS.md note)"}`

## Chore Description

Issue #73 replaces #14 (remaining items), #15, #33, #39, #42 and #56, and covers #71. It fixes one
agent bug and closes the gaps where important behaviour is checked by no automated gate. Everything
runs on a local Supabase stack or on the CI runner's own Docker stack; nothing touches a hosted
Supabase or a real external service.

1. **Escalation flag bug** (`apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`, `runTool`,
   currently lines 174 to 188). The per-turn `escalated` flag is set to `true` before
   `runEscalateToHost` runs. When the model's first `escalate_to_host` call has invalid input
   (`INVALID_QUESTION_TEXT`), the corrected second call gets `ALREADY_ESCALATED_TEXT` and no
   `unanswered_question` row is ever written. Fix: set the flag only when the returned text equals
   `ESCALATED_TEXT`. Tool calls of a round run sequentially (`for ... of reply.toolCalls.entries()`
   with `await`), so setting the flag after the await cannot let two escalations through. It stays
   replay-safe because the step memo returns the same text on a replay.
2. **Web integration cleanup** (#71 and the leftover from #14). `host-content.integration.test.ts`
   and `auth-errors.integration.test.ts` log in fresh users (and `host-content` creates a tenant
   through `create_tenant`) and never delete them. Switch both to the `fixture-tenant.ts` pattern:
   module-level `localServiceClient()`, `describe.skipIf(!env || !service)`, `trackUser` for every
   fresh login, every `create_tenant` id recorded, and `afterAll` calling `deleteFixture` and
   asserting `{ guest: 0, conversation: 0, message: 0, tenant: 0 }`. Then drop the doc sentence that
   says these two tests may leave rows behind.
3. **Remove the property delete loop** in `host-content`'s `finally` block (lines 253 to 258): the
   fixture cleanup replaces it (deleting the tenant cascades its properties, units and kb entries).
4. **Make the truncated-version check always run** (`host-content`, lines 153 to 160). Today it is
   guarded by `if (truncated !== fresh)`, which is always true as strings (`Z` vs `+00:00`), but the
   real risk is the opposite: when the sub-millisecond digits of `fresh` are zero, the truncated
   version is the same instant and the update is `saved`, not `conflict`. Build a stale version that
   is always a different instant and assert `conflict` without the `if`.
5. **DOM test environment for `apps/web`**: jsdom plus `@testing-library/react` (and its peer
   `@testing-library/dom`) as dev dependencies; files named `*.dom.test.tsx` run in jsdom through a
   Vitest `projects` entry, every other test stays on `node`. `yarn knip` must still pass.
6. **DOM test for the Reload flow (#33)**: `FormMessage` conflict, click Reload, `refresh()` called
   once; `UnitForm` conflict then a rerender with a newer `initialUpdatedAt` and new values shows the
   new `defaultValue`s (proves the `key={view.key}` remount).
7. **DOM tests for the live inbox**: (a) draft kept when a teammate answers, Remove drops the card;
   (b) a failed Dismiss keeps the card and shows it open again. Test (b) fails today: the Dismiss
   form's action is the server action itself, so a rejection is thrown to the error boundary, and
   `onSubmit={() => closeHere(id)}` leaves the id in `closedHere` for good (a later teammate close
   would then drop the host's draft). Fix the component.
8. **CI integration step**: extend the `db` job in `.github/workflows/ci.yml` so that, after pgTAP
   passes, it installs Node 24 and dependencies, exports `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_MAILPIT_URL` from `supabase status -o env`, and runs
   `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent --force`.
9. **Fail instead of skip in CI**: with `REQUIRE_LOCAL_STACK=1`, the agent's `localAgentStack()` /
   `localServiceStack()` and the web integration tests' env and service checks throw their reason
   instead of skipping; with `REQUIRE_OTP_CODE=1`, `loginWithOtp` throws instead of falling back to
   the token hash. Both flags are set in the new CI step only. Turborepo 2 runs tasks in strict env
   mode, so both flags and the three Supabase variables must be declared as `passThroughEnv` on the
   `web#test` and `guest-communication-agent#test` tasks in `turbo.json`, or they never reach Vitest.
10. **Agent AGENTS.md note**: a local run on a shared stack needs `yarn supabase stop && yarn supabase start`
    from the checkout whose signing key should be trusted; otherwise the integration tests skip.

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - the ADW profile: commands, protected actions (local Supabase only, no dev
  servers, no `--no-verify`, no em-dashes), test layers. Its Tests section must be updated for the
  new DOM layer and the `REQUIRE_LOCAL_STACK` behaviour (root `AGENTS.md` says keep it in step).
- `AGENTS.md` - repo rules (yarn only, conventional commits, lefthook, doc convention).
- `docs/conditional-docs.md` - doc index; the `integration-test-fixture.md` and `host-inbox.md`
  entries get one extra condition each.
- `docs/design/multi-tenant.md` - D9 (escalation to host, unanswered questions inbox) for context.
- `apps/guest-communication-agent/AGENTS.md` - workspace rules; gets the shared-stack note (task 10).
- `apps/guest-communication-agent/ENGINEERING.md` - read before changing the agent loop (step memo,
  replay).
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md` - documents the per-turn
  escalation guard; update the sentence on when the guard trips.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - the bug (`runTool`, lines 174 to 188).
- `apps/guest-communication-agent/src/tenant-agent/escalate-tool.ts` - `ESCALATED_TEXT`,
  `ALREADY_ESCALATED_TEXT`, `INVALID_QUESTION_TEXT`, `runEscalateToHost`.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - harness (`harness()`,
  `escalateReply`, `memoizingStep`, `IDS`, `HOLDING_TEXT`) for the new unit case.
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts` - `localAgentStack()` (lines 66 to 93).
- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts` - `localServiceStack()`, used by
  the escalate, kb-search, plan-limits and outbox integration tests; must also fail when required.
- `apps/guest-communication-agent/tests/tenant-agent/agent-token.integration.test.ts`,
  `kb-search.integration.test.ts`, `escalate.integration.test.ts`, `plan-limits.integration.test.ts`,
  `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` - consumers of the two
  stack helpers (no change needed beyond the helpers, they await them at module level).
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - mentions the signing key and
  restart; check it stays consistent with the AGENTS note.
- `apps/web/AGENTS.md` - web rules (integration tests skip when the stack is down, fixture pattern,
  `@/` imports also in `vi.mock` specifiers); gets the DOM test and `REQUIRE_LOCAL_STACK` rules.
- `apps/web/app_docs/integration-test-fixture.md` - lines 66 to 69 to rewrite (task 2); add the
  `REQUIRE_LOCAL_STACK` / `REQUIRE_OTP_CODE` flags.
- `apps/web/app_docs/host-inbox.md` - live inbox doc; add the failed-Dismiss behaviour.
- `apps/web/app_docs/host-content-edits.md` - the optimistic locking and Reload flow being DOM-tested.
- `apps/web/package.json` - dev dependencies to add.
- `apps/web/vitest.config.ts` - split into `node` and `dom` projects.
- `apps/web/tests/integration/local-supabase.ts` - `localSupabase()`, `loginWithOtp` (token hash
  fallback at lines 107 to 118); gets `skipOrFail` and `readOtp`.
- `apps/web/tests/integration/fixture-tenant.ts` - `localServiceClient`, `trackUser`, `deleteFixture`
  (unchanged, reused).
- `apps/web/tests/integration/host-content.integration.test.ts` - tasks 2, 3, 4.
- `apps/web/tests/integration/auth-errors.integration.test.ts` - task 2.
- `apps/web/tests/integration/login.integration.test.ts`,
  `apps/web/tests/integration/guest-messages.integration.test.ts` - the reference fixture pattern;
  their skip warnings switch to `skipOrFail` (task 9).
- `apps/web/tests/integration/demo-seed.ts` - `DEMO_SEED.hostBEmail` is a seeded user that
  `host-content` logs in: it must never be tracked (`deleteFixture` refuses seeded ids).
- `apps/web/src/app/dashboard/form-message.tsx`, `apps/web/src/app/dashboard/unit-form.tsx`,
  `apps/web/src/lib/form-state.ts`, `apps/web/src/lib/optimistic-update.ts` (`CONFLICT_TEXT`) - the
  Reload flow under test.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx` - the live inbox; the Dismiss fix.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.unit.test.tsx` - static render tests; its
  header comment says the project has no DOM environment and must be updated.
- `apps/web/src/app/dashboard/inbox/answer-form.tsx` - the card's answer form (`textarea[name="answer"]`,
  `onDraftChange`, Send answer disabled when `closed`).
- `apps/web/src/lib/inbox-live.ts` - `mergeInboxCards`, `ANSWERED_BY_TEAMMATE_TEXT`.
- `apps/web/src/lib/open-questions-subscription.ts` - `subscribeToQuestionChanges`, mocked in the DOM
  test so it can fire a Realtime change.
- `apps/web/src/app/dashboard/inbox/actions.ts` - `dismissQuestionAction`, mocked in the DOM test.
- `.github/workflows/ci.yml` - the `db` job to extend.
- `turbo.json` - `web#test` and `guest-communication-agent#test` need `passThroughEnv`.
- `knip.json` - the web workspace's `entry` globs (add `src/**/*.test.tsx`); knip's Vitest plugin
  reads `projects[].test.environment`, so `jsdom` counts as used.
- `supabase/config.toml` - `[auth.email.template.magic_link]` loads the 6-digit template from
  `supabase/templates` on a fresh `supabase start` (why `REQUIRE_OTP_CODE=1` holds in CI).

### New Files

- `apps/web/src/app/dashboard/form-reload.dom.test.tsx` - DOM tests for `FormMessage` Reload and the
  `UnitForm` remount (task 6).
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.dom.test.tsx` - DOM tests for the live inbox
  (task 7).
- `apps/web/tests/integration/local-supabase.unit.test.ts` - unit tests for `skipOrFail` and `readOtp`.
- `apps/guest-communication-agent/tests/tenant-agent/require-local-stack.ts` - the pure
  `requireReadyWhenFlagged` helper both stack helpers call.
- `apps/guest-communication-agent/tests/tenant-agent/require-local-stack.unit.test.ts` - its unit test.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Install the worktree per the profile

- Follow the profile's Install section: copy the existing env files and `supabase/signing_keys.json`
  from the main checkout (report any that are missing, never invent one), `yarn install --immutable`.

### 2. Fix the escalation flag (agent, task 1)

- In `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`, import `ESCALATED_TEXT` from
  `@/tenant-agent/escalate-tool` next to `ALREADY_ESCALATED_TEXT`.
- In `runTool`, replace the `escalated = true; return runEscalateToHost(...)` sequence with:
  `const text = await runEscalateToHost({...same params...}); if (text === ESCALATED_TEXT) { escalated = true; } return text;`
- Update the comment above `let escalated = false;` to say: one successful escalation per turn; a
  later call gets a fixed answer without a step or a database call; an invalid call does not count.
- Keep the existing guard `if (escalated) return ALREADY_ESCALATED_TEXT;` unchanged.

### 3. Unit test for the escalation fix

- In `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts`, next to
  `"escalates once per turn even when the model asks twice"`, add
  `it("escalates on the corrected call after an invalid escalate_to_host input", ...)`:
  - `h.generateReply.mockResolvedValueOnce(escalateReply(0, "")).mockResolvedValueOnce(escalateReply(1)).mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT })`.
  - Run with `memoizingStep()`; expect `{ status: "replied", replyId: IDS.replyId }`.
  - `expect(h.escalate).toHaveBeenCalledTimes(1)` and
    `expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Is there a sauna nearby?")`.
  - Tool step ids in the memo are `["tool-0-0", "tool-1-0"]`; the second model call's messages
    contain `INVALID_QUESTION_TEXT` (import it), the third's contain `ESCALATED_TEXT` and not
    `ALREADY_ESCALATED_TEXT`.
- Add a replay case in the same block (or extend the test): retry with `memoizingStep(memo)` after a
  failed save (`h.saveReply.mockRejectedValueOnce(...)`) and assert `h.escalate` is still called once,
  proving the flag derived from the memoized text stays replay-safe.
- Run `yarn turbo run test --filter=./apps/guest-communication-agent` and confirm the new case fails on
  the old code (revert step 2 locally if needed to see it fail, then restore).

### 4. Agent: fail instead of skip under `REQUIRE_LOCAL_STACK=1` (task 9, agent half)

- Create `apps/guest-communication-agent/tests/tenant-agent/require-local-stack.ts`:
  - `export function requireReadyWhenFlagged<T extends { ready: true } | { ready: false; reason: string }>(stack: T, label: string, env: Record<string, string | undefined> = process.env): T`.
  - When `env.REQUIRE_LOCAL_STACK === "1"` and `!stack.ready`, throw
    `new Error(\`[${label}] REQUIRE_LOCAL_STACK=1 but ${stack.reason}\`)`; otherwise return `stack`.
  - Short header comment: CI sets the flag so a missing stack fails the run instead of skipping it.
- In `tests/tenant-agent/local-stack.ts`, rename the current body to a non-exported
  `probeLocalAgentStack()` and make `localAgentStack()` return
  `requireReadyWhenFlagged(await probeLocalAgentStack(), "local-stack")`.
- Do the same in `tests/outbox/local-service-stack.ts` (`probeLocalServiceStack()` +
  `requireReadyWhenFlagged(..., "local-service-stack")`, imported from `../tenant-agent/require-local-stack`).
- Add `tests/tenant-agent/require-local-stack.unit.test.ts`: returns a ready stack with and without
  the flag; returns a not-ready stack when the flag is unset or `"0"`; throws an error containing the
  reason when the flag is `"1"`. Pass `env` explicitly, never mutate `process.env`.
- The integration test files keep their `console.warn` skip lines; no change needed there because the
  helpers throw at module level, which fails the file with the reason.

### 5. Agent AGENTS.md note (task 10)

- Append a `## Integration tests` section to `apps/guest-communication-agent/AGENTS.md`:
  `*.integration.test.ts` run against the local stack and skip when it is down or when the running
  stack does not publish the `kid` of this checkout's `supabase/signing_keys.json`. On a stack shared
  by several checkouts (worktrees), run `yarn supabase stop && yarn supabase start` from the checkout
  whose signing key should be trusted, otherwise these tests skip. CI sets `REQUIRE_LOCAL_STACK=1`, so
  there they fail with the reason instead of skipping.
- In `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`, update the sentence
  about the per-turn guard: only a successful escalation (`ESCALATED_TEXT`) sets it; an invalid input
  does not.

### 6. Web: `skipOrFail` and `readOtp` (task 9, web half)

- In `apps/web/tests/integration/local-supabase.ts`:
  - Add `export function skipOrFail(message: string, env: Record<string, string | undefined> = process.env): void`:
    throws `new Error(\`REQUIRE_LOCAL_STACK=1: ${message}\`)`when`env.REQUIRE_LOCAL_STACK === "1"`,
else `console.warn(message)`.
  - Extract the mail parsing into
    `export function readOtp(mail: { Text: string; HTML: string }, email: string, env = process.env): { code: string } | { tokenHash: string }`:
    returns `{ code }` when the 6-digit code is in `mail.Text`; when there is no code and
    `env.REQUIRE_OTP_CODE === "1"`, throws an error saying the 6-digit template is not loaded
    (restart the stack to pick up `supabase/templates`); otherwise returns `{ tokenHash }`, or throws
    the existing "carries neither a code nor a token" error.
  - `loginWithOtp` uses `readOtp`; keep the `console.warn` for the token-hash fallback.
  - Export the `MailpitMessage` type only if the unit test needs it (knip flags unused exports).
- Add `apps/web/tests/integration/local-supabase.unit.test.ts` (matched by `tests/**/*.unit.test.ts`):
  `skipOrFail` warns without the flag (spy on `console.warn`) and throws with it; `readOtp` returns the
  code, returns the token hash without the flag, throws with `REQUIRE_OTP_CODE=1` when only a token
  hash is present, and throws when neither is present.
- Replace the module-level skip warnings in all four web integration tests
  (`login`, `guest-messages`, `host-content`, `auth-errors`) with `skipOrFail(...)`, keeping their
  messages: one call when `!env`, one when `env && !service`.

### 7. Web: `auth-errors.integration.test.ts` cleanup (task 2)

- Import `afterAll`; import `deleteFixture`, `localServiceClient`, `trackUser` from `./fixture-tenant`.
- At module level: `const service = env ? await localServiceClient() : null;` plus the `skipOrFail`
  call for `env && !service`.
- `describe.skipIf(!env || !service)(...)`; inside: `const createdUsers: string[] = [];`.
- In `beforeAll`, right after `loginWithOtp`, `createdUsers.push(await trackUser(client));` (before any
  other check, so a later failure still cleans up). Guard with `if (!env || !service) return;`.
- `afterAll`: `if (!service) return;` then
  `expect(await deleteFixture(service, { tenantIds: [], userIds: createdUsers })).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 })`.

### 8. Web: `host-content.integration.test.ts` cleanup, loop removal, truncated version (tasks 2, 3, 4)

- Import `afterAll`; import `deleteFixture`, `localServiceClient`, `trackUser` from `./fixture-tenant`;
  add module-level `service` like step 7; `describe.skipIf(!env || !service)`.
- Inside the describe: `const createdUsers: string[] = []; const createdTenants: string[] = [];` and an
  `afterAll` that calls `deleteFixture(service, { tenantIds: createdTenants, userIds: createdUsers })`
  and asserts `{ guest: 0, conversation: 0, message: 0, tenant: 0 }`.
- Replace the local `userId()` helper with `trackUser`: `const ownerId = await trackUser(owner); createdUsers.push(ownerId);`
  and the same for `staff`. Never track `hostB` (`DEMO_SEED.hostBEmail`, a seeded user that
  `deleteFixture` refuses).
- After `create_tenant`: `expect(tenant.error).toBeNull(); createdTenants.push(tenant.data as string);`.
- Remove the `created` array, its pushes, the `try` and the whole `finally` delete loop (task 3); the
  tenant delete cascades the properties, units and kb entries. No delete loop remains, so no
  `.delete().select('id')` collection is needed.
- Task 4: add a test-local helper `staleVersion(fresh: string): string`:
  - Parse the fractional seconds of `fresh` (PostgREST trims trailing zeros, and the fraction can be
    absent), pad to 6 digits.
  - If digits 4 to 6 are not all zero, return `new Date(fresh).toISOString()` (a different instant).
  - Otherwise return `fresh` with the fraction rewritten to the 6-digit value whose last digit is
    `(d + 1) % 10` (keep the `+00:00` suffix), a different instant one microsecond away.
  - Replace the `if (truncated !== fresh) {...}` block with
    `expect((await updateUnit(owner, unitId, staleVersion(fresh), unitValue("Loft"))).status).toBe("conflict");`
    with no `if`. Reword the comment: a version that is not the exact stored microsecond value
    (a Date round trip, or one microsecond off) never matches.
- Remove the now unused `SupabaseClient` type import if nothing else uses it.

### 9. Web: rewrite the fixture doc sentence (task 2)

- In `apps/web/app_docs/integration-test-fixture.md`, replace lines 66 to 69 ("Auth users and tenants
  are not in the query: the `auth-errors` and `host-content` integration tests may still leave ...")
  with: every web integration test deletes the users and tenants it creates, so the counts of
  `auth.users` and `public.tenant` are also unchanged; add the read-only count query
  `docker exec supabase_db_host-issebya psql -U postgres -At -c "select (select count(*) from auth.users), (select count(*) from public.tenant)"`.
- Add a short "CI" paragraph: the `db` job runs the integration tests with `REQUIRE_LOCAL_STACK=1`
  (a missing stack or service key fails instead of skipping) and `REQUIRE_OTP_CODE=1` (no token-hash
  fallback); point at `skipOrFail` and `readOtp`.
- In "Adding an integration test", step 1: get `localServiceClient()` at module level and skip with
  `describe.skipIf(!env || !service)`, reporting through `skipOrFail`.

### 10. Web: DOM test environment (task 5)

- `yarn workspace web add -D jsdom @testing-library/react @testing-library/dom` (the last is the peer
  dependency of `@testing-library/react` 16; Yarn Berry needs it declared).
- Rewrite `apps/web/vitest.config.ts` test section as two Vitest projects that inherit the root
  settings (`resolve.alias`, `testTimeout`, `env`) with `extends: true`:
  - `{ extends: true, test: { name: "node", environment: "node", include: [<the current five globs>] } }`
  - `{ extends: true, test: { name: "dom", environment: "jsdom", include: ["src/**/*.dom.test.tsx"] } }`
  - Keep `testTimeout: 30000` and `env` at the root `test` level. Update the header comment: tests
    that need a DOM are named `*.dom.test.tsx` and run in jsdom; everything else runs on node.
- In `knip.json`, web workspace `entry`: add `"src/**/*.test.tsx"`. Run `yarn knip`; knip's Vitest
  plugin reads `projects[].test.environment`, so `jsdom` counts as used. If knip still reports
  `jsdom` or `@testing-library/dom` as unused, fix the cause (for `@testing-library/dom`, import
  `screen`/`fireEvent` from it directly in the DOM tests) rather than ignoring it.
- With `globals` off, Testing Library's automatic cleanup does not register: every DOM test file calls
  `afterEach(cleanup)`.
- Add to `apps/web/AGENTS.md`: component tests that need a DOM are `*.dom.test.tsx` (jsdom project in
  `vitest.config.ts`), use `@testing-library/react`, call `afterEach(cleanup)`, and mock
  `next/navigation`; every other test runs on node. Also: integration tests report a skip through
  `skipOrFail`, which fails under `REQUIRE_LOCAL_STACK=1` (CI).

### 11. Web: DOM test for the Reload flow (task 6)

- Create `apps/web/src/app/dashboard/form-reload.dom.test.tsx`:
  - `const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));`
    `vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));` (use `@/` aliases for
    every `vi.mock` / `await import` of `src` modules, per `apps/web/AGENTS.md`).
  - `afterEach(() => { cleanup(); refresh.mockClear(); })`.
  - Test 1: render `<FormMessage state={{ status: "conflict", message: CONFLICT_TEXT, round: 1 }} />`,
    click `getByRole("button", { name: "Reload" })`, `expect(refresh).toHaveBeenCalledTimes(1)`.
  - Test 2: `UnitForm` remount. A complete valid `RawValues` object `v1` (all `UNIT_FIELDS`: name
    "Loft", type "apartment", max_guests "4", nightly_price "120.50", currency "EUR", times, etc.)
    and `v2` (name "Loft 2", max_guests "3"). The action is `vi.fn(async (prev, formData) => nextFormState(prev, { status: "conflict", message: CONFLICT_TEXT, values: { ...v1, max_guests: "9" }, updatedAt: "v1" }))`.
    Render `<UnitForm action={action} initial={v1} initialUpdatedAt="v1" submitLabel="Save" />`,
    submit (`fireEvent.submit` on the form inside `act`), await `findByRole("alert")` containing
    `CONFLICT_TEXT` and the Reload button, and check Max guests shows `9` (the user's input kept).
    `rerender` with `initial={v2}` and `initialUpdatedAt="v2"`: assert `getByLabelText("Name")` has
    value `"Loft 2"`, Max guests has value `"3"`, the hidden `loaded_updated_at` is `"v2"`, and no
    `alert` is shown. This fails if the form loses `key={view.key}` (uncontrolled inputs would keep
    the old values).

### 12. Web: live inbox DOM tests and the Dismiss fix (task 7)

- Create `apps/web/src/app/dashboard/inbox/inbox-live-refresh.dom.test.tsx`:
  - Mocks (with `vi.hoisted`): `next/navigation` (`useRouter` returns a stable `{ refresh }`),
    `@/lib/supabase/client` (`createClient: vi.fn()`), `@/lib/open-questions-subscription`
    (`subscribeToQuestionChanges: vi.fn((_client, _topic, onChange) => { captured.onChange = onChange; return () => {}; })`),
    `@/app/dashboard/inbox/actions` (`answerQuestionAction: vi.fn()`, `dismissQuestionAction: vi.fn()`).
    Then `const { InboxLiveRefresh } = await import("@/app/dashboard/inbox/inbox-live-refresh");`.
  - Reuse the `question(id, text)` builder from the existing unit test (copy it; two questions q1, q2).
  - Test A, teammate answers while drafting: render with `[q1, q2]`; in q1's `article`, `fireEvent.change`
    the `textarea[name="answer"]` to "Yes, behind the house."; `act(() => captured.onChange({ id: q1.id, status: "answered" }))`;
    expect `refresh` called; `rerender` with a new array `[q2]`. Assert two articles remain, q1's card
    has `role="status"` text `ANSWERED_BY_TEAMMATE_TEXT`, a Remove button, its Send answer button is
    disabled, its draft is still in the textarea, and no Dismiss button in that card. Click Remove:
    only q2's article remains.
  - Test B, failed Dismiss: `dismissQuestionAction.mockRejectedValueOnce(new Error("network down"))`;
    render with `[q1, q2]`; click q1's Dismiss inside `act` and wait for the action to settle; `rerender`
    with a new array `[q1, q2]` (the refreshed list still holds it). Assert q1's card is present and
    open: Dismiss button present, no Remove button, no closed note, Send answer enabled, and an alert
    saying the dismiss failed. Then prove the card is fully open again: type a draft into q1, fire
    `captured.onChange({ id: q1.id, status: "answered" })`, rerender with `[q2]`, and assert q1's card
    is kept with `ANSWERED_BY_TEAMMATE_TEXT` (today `closedHere` still holds q1, so it is dropped).
  - `afterEach(cleanup)` and `vi.clearAllMocks()`.
- Run it and confirm Test B fails on the current component, then fix
  `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx`:
  - Add `reopenHere(id)` that removes the id from `closedHere` (`withoutId`).
  - Add `const [dismissFailed, setDismissFailed] = useState<ReadonlySet<string>>(() => new Set());`
    and `const DISMISS_FAILED_TEXT = "Could not dismiss the question. Try again.";`.
  - Replace the Dismiss form with a client action wrapper:
    `function dismissAction(id: string) { return async () => { closeHere(id); setDismissFailed((prev) => withoutId(prev, id)); try { await dismissQuestionAction(id); } catch { reopenHere(id); setDismissFailed((prev) => withId(prev, id)); } }; }`
    and `<form action={dismissAction(question.id)}>` (drop `onSubmit`). `closeHere` stays first, so a
    refresh that lands before the action returns still drops the dismissed card.
  - Render `{dismissFailed.has(question.id) ? <p role="alert">{DISMISS_FAILED_TEXT}</p> : null}` in an
    open card.
  - Update the component's header comment: a failed Dismiss reopens the card and says so.
- Update the header comment of `inbox-live-refresh.unit.test.tsx`: the interactive paths are covered
  in `inbox-live-refresh.dom.test.tsx`.
- Add one line to `apps/web/app_docs/host-inbox.md`: a failed Dismiss keeps the card open with an
  error line, and the card keeps its draft protection.

### 13. turbo.json pass-through env (task 9 prerequisite)

- On both `web#test` and `guest-communication-agent#test`, add
  `"passThroughEnv": ["REQUIRE_LOCAL_STACK", "REQUIRE_OTP_CODE", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_MAILPIT_URL"]`.
  Turborepo 2 strict env mode drops undeclared variables, so without this the CI flags never reach
  Vitest and the tests would silently skip.

### 14. CI: integration tests in the `db` job (tasks 8 and 9)

- In `.github/workflows/ci.yml`, after `Database tests (pgTAP)` in the `db` job, add:
  - `Enable Corepack` (`corepack enable`).
  - `Set up Node` (`actions/setup-node@v4`, `node-version: "24"`, `cache: "yarn"`).
  - `Install dependencies` (`yarn install --immutable`).
  - `Export the local Supabase env for the integration tests`: read `supabase status -o env` once,
    extract `API_URL`, `ANON_KEY` and `MAILPIT_URL` (falling back to `INBUCKET_URL`) with values
    unquoted, fail (`exit 1`) if any is empty, and append
    `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_MAILPIT_URL` to
    `$GITHUB_ENV`. Never echo the values. Comment: the runner's own local stack, a fresh
    `supabase start` loads `supabase/templates`, so the 6-digit template is active.
  - `Integration tests (local stack required)` with `env: { REQUIRE_LOCAL_STACK: "1", REQUIRE_OTP_CODE: "1" }`
    running `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent --force`.
- Leave the `check` job unchanged (no flags, integration tests skip there).
- No em-dash in the workflow (the `No em-dashes` CI step checks it).

### 15. Profile and doc index

- `.adw/project.md` Tests section: add the DOM layer (`*.dom.test.tsx`, Vitest jsdom project in
  `apps/web`), and note that integration tests fail instead of skipping when `REQUIRE_LOCAL_STACK=1`
  (set only in the CI `db` job, together with `REQUIRE_OTP_CODE=1`). Keep the nine headings and order.
- `docs/conditional-docs.md`: on the `apps/web/app_docs/integration-test-fixture.md` entry add
  "When changing `REQUIRE_LOCAL_STACK` / `REQUIRE_OTP_CODE` or the CI integration step"; on
  `apps/web/app_docs/host-inbox.md` add "When changing the Dismiss action or its failure handling".

### 16. Run the validation commands

- Run every command in `Validation Commands` in order, including the before/after user and tenant
  counts, and fix anything that fails without weakening a test, rule or type.
- After the PR's CI run, open the `db` job log (`gh run view <run-id> --log --job <db-job-id>`) and
  confirm `agent-token`, `kb-search`, `escalate`, `plan-limits`, `outbox` and all four web integration
  files report passed tests, not skipped ones, and no `[... ] skipped:` / `Skipping` line appears.

## Test Coverage

- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` (Vitest unit): invalid
  first `escalate_to_host` then a valid one escalates exactly once with the run's message id, also on
  replay. Catches the flag bug; today the second call gets `ALREADY_ESCALATED_TEXT` and `store.escalate`
  is never called.
- `apps/guest-communication-agent/tests/tenant-agent/require-local-stack.unit.test.ts` (Vitest unit):
  `REQUIRE_LOCAL_STACK=1` turns a not-ready stack into an error with its reason. Catches a regression
  that would let CI silently skip the agent integration tests.
- `apps/web/tests/integration/local-supabase.unit.test.ts` (Vitest unit): `skipOrFail` throws under
  `REQUIRE_LOCAL_STACK=1`; `readOtp` refuses the token-hash fallback under `REQUIRE_OTP_CODE=1`.
  Catches the same silent-skip and silent-fallback regressions on the web side.
- `apps/web/src/app/dashboard/form-reload.dom.test.tsx` (new Vitest DOM layer, jsdom): Reload calls
  `router.refresh()` once; `UnitForm` remounts with the newer server values. Nothing renders these
  client components interactively today.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.dom.test.tsx` (Vitest DOM): a teammate's answer
  keeps the drafting host's card with the note and Remove drops it; a failed Dismiss keeps the card
  open and draft-protected. The second test fails without the component fix.
- `host-content.integration.test.ts` and `auth-errors.integration.test.ts` (Vitest integration, local
  Supabase): now assert zero leftovers in `afterAll`, and the truncated-version conflict is asserted
  unconditionally. Catches data leaks into the local database and the formerly skippable check.
- The CI `db` job (config change) is itself the gate that runs the integration layer with the flags;
  it needs no test of its own beyond reading its log once (step 16).

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn supabase start` - local stack for the integration tests (idempotent; local Docker only).
- `docker exec supabase_db_host-issebya psql -U postgres -At -c "select (select count(*) from auth.users), (select count(*) from public.tenant)"` - user and tenant counts before the web tests (read-only).
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of the changed workspaces.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting of every changed file (code, markdown, workflow, json).
- `yarn knip` - no unused dependency (`jsdom`, Testing Library) or export after the change.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent --force` - unit, DOM and integration tests of both workspaces.
- `docker exec supabase_db_host-issebya psql -U postgres -At -c "select (select count(*) from auth.users), (select count(*) from public.tenant)"` - counts after the web tests; must equal the first reading.
- `REQUIRE_LOCAL_STACK=1 REQUIRE_OTP_CODE=1 yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent --force` - the CI step locally: nothing may skip. Needs a stack started from a checkout whose `supabase/signing_keys.json` matches this worktree's copy (see the agent AGENTS note).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps still build.
- `yarn turbo run test` - the full pre-push suite lefthook runs.
- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'; git diff develop -U0 | grep -n $'\xe2\x80\x94'` - no em-dash in any changed line (both must print nothing).

## Notes

- Never edit an applied migration; this chore touches no migration and no `supabase/` file.
- Never start a dev server; the DOM tests render components in jsdom, no browser or Next server.
- `host-content` logs in the seeded host B by OTP; that user must not be passed to `deleteFixture`
  (it throws on seeded ids). Only `owner` and `staff` are tracked.
- Deleting the `host-content` tenant cascades its properties, units, kb entries and memberships, so
  the `staff` membership goes with it before the staff user is deleted.
- PostgREST returns `updated_at` like `2026-12-16T10:00:00.1234+00:00` (trailing zeros trimmed, the
  fraction absent when zero); `staleVersion` must handle all of those.
- Vitest 4 removed `environmentMatchGlobs`; use `test.projects` with `extends: true`. If jsdom lacks
  `crypto.randomUUID` (used by `AnswerForm`), Node's global `crypto` is still present in Vitest's
  jsdom environment; verify before adding any polyfill.
- React 19 throws an error from a form action to the nearest error boundary, which is why the Dismiss
  wrapper catches the rejection itself.
- CI's `check` job keeps running `yarn turbo run test` without a stack; there the integration tests
  still skip, as intended. Only the `db` job sets the flags.
- No E2E suite exists (profile: E2E none, `web` dev server not started by ADW); the DOM tests are the
  regression layer for these client components, so no screenshot review is needed.
- Commits: `fix(guest-communication-agent): ...` for the flag fix, `test(web): ...` /
  `fix(web): ...` for the web parts, and `ci: ...` (no scope) for the workflow and `turbo.json`, or
  one unscoped multi-workspace commit.
