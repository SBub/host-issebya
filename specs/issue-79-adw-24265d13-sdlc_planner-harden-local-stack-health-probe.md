# Chore: Harden the local stack health probes against a loaded machine

## Metadata

issue_number: `79`
adw_id: `24265d13`
issue_json: `{"number":79,"title":"tech debt: probeLocalServiceStack() in apps/guest-communication-agent/tests/outbox/local-service-stack.ts treat","body":"Raised by the ADW review of PR #78 (run fb805668). probeLocalServiceStack() treats the stack as unreachable when GET /auth/v1/health takes longer than 2000 ms (AbortSignal.timeout(2000)). Under REQUIRE_LOCAL_STACK=1 (CI db job) the slow probe now fails the whole job: a flaky gate. Suggested resolution: raise the timeout or retry the fetch two or three times with a short delay; check tests/tenant-agent/local-stack.ts for the same short probe timeout. Verify by running REQUIRE_LOCAL_STACK=1 REQUIRE_OTP_CODE=1 yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent --force several times in a row with no failure."}`

## Chore Description

The integration tests of `apps/guest-communication-agent` and `apps/web` decide at module load
(top-level `await`) whether the local Supabase stack is usable. Each decision ends in a single
HTTP probe with `AbortSignal.timeout(2000)` and no retry:

- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts`, `probeLocalServiceStack()`:
  `GET ${API_URL}/auth/v1/health`. Used by `outbox`, `escalate`, `kb-search`, `plan-limits`,
  `reservation-sweeper` and `stripe-billing-event` integration tests.
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts`, `probeLocalAgentStack()`:
  `GET ${API_URL}/auth/v1/.well-known/jwks.json` (same 2000 ms, no retry). Used by every agent
  integration test.
- `apps/web/tests/integration/local-supabase.ts`, `localSupabase()`: `GET ${url}/auth/v1/health`
  with the anon key (same 2000 ms, no retry). Used by every web integration test. The issue's
  verification command runs `apps/web` in parallel with the agent under `REQUIRE_LOCAL_STACK=1`,
  where a slow probe here fails the job the same way (through `skipOrFail`), so it is in scope.

When both workspaces run their suites in parallel (turbo plus Vitest workers, all hitting the same
local Kong/GoTrue), a probe can take more than 2 s. Locally the tests then skip silently; in the
CI `db` job (`REQUIRE_LOCAL_STACK=1`) `requireReadyWhenFlagged` / `skipOrFail` turn that into a
failed job. A flaky gate.

Fix: route every probe through a small retrying fetch helper: up to 3 attempts, each with a 5000 ms
timeout, 1000 ms pause between attempts; an attempt fails when `fetch` throws (connection refused,
abort on timeout) or the response is not `ok`. Worst case on a hung stack is about 17 s, paid only
when the stack is genuinely broken; a stopped stack is still detected immediately, because
`yarn supabase status` fails before any probe runs, and a refused connection fails each attempt
at once. A healthy stack answers on the first attempt with no added delay. The probes run at module
top level (collection), which no Vitest test or hook timeout bounds, so a longer probe cannot turn
into a timeout failure.

Behaviour notes:

- `probeLocalServiceStack()` today accepts any HTTP response (it only catches a thrown fetch). With
  the helper it requires `response.ok`, like the web probe already does. A non-ok health response
  means GoTrue is not ready, which is exactly the "not reachable" case; the reason string stays
  `the local Supabase API is not reachable`.
- `probeLocalAgentStack()` keeps its two distinct reasons: transport failure after all retries is
  `the local JWKS is not reachable`; a reachable JWKS without the local `kid` is still the
  "restart it" reason and is never retried (it is a configuration fact, not load).
- No reason string, export name, or skip/fail semantics change.

## Relevant Files

Use these files to resolve the chore:

- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts` - holds
  `probeLocalServiceStack()` with the 2000 ms single-shot health probe the issue names.
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts` - holds
  `probeLocalAgentStack()` with the same 2000 ms single-shot JWKS probe; the issue asks for the
  same change here.
- `apps/guest-communication-agent/tests/tenant-agent/require-local-stack.ts` - turns a not-ready
  probe into a thrown error under `REQUIRE_LOCAL_STACK=1`; unchanged, but it is why the flake
  fails CI. The new helper sits next to it.
- `apps/guest-communication-agent/tests/tenant-agent/require-local-stack.unit.test.ts` - model for
  the new unit test (injected dependencies, no real network).
- `apps/web/tests/integration/local-supabase.ts` - `localSupabase()` with the same 2000 ms
  single-shot health probe; `skipOrFail` fails the web suites on it under `REQUIRE_LOCAL_STACK=1`.
- `apps/web/tests/integration/local-supabase.unit.test.ts` - existing unit tests of
  `skipOrFail` and `readOtp`; the web helper's unit test goes here.
- `apps/guest-communication-agent/AGENTS.md` - "Integration tests" section; add one line about the
  retrying probe.
- `apps/web/AGENTS.md` - integration test rules (local only, skip through `skipOrFail`); read, and
  add one line about the retrying probe.
- `apps/web/app_docs/integration-test-fixture.md` - "CI" section describes `REQUIRE_LOCAL_STACK=1`;
  add a sentence that the stack probes retry so a loaded runner does not fail the job.
- `apps/guest-communication-agent/vitest.config.ts`, `apps/web/vitest.config.ts` - confirm the
  probes run at collection time (top-level `await`), outside any test or hook timeout; no change.
- `knip.json` - `tests/**/*.ts` is already a project glob in both apps and `*.test.ts` are entries,
  so a new helper module imported by tests and a unit test is covered; no change.
- `docs/conditional-docs.md` - checked; `apps/web/app_docs/integration-test-fixture.md` matches
  ("When changing `REQUIRE_LOCAL_STACK` ... or the CI integration step"). No new doc, so no new
  index entry.
- `.adw/project.md` - Tests section describes the skip behaviour; facts do not change, no edit.

### New Files

- `apps/guest-communication-agent/tests/tenant-agent/probe-fetch.ts` - the retrying probe helper
  shared by both agent stack modules.
- `apps/guest-communication-agent/tests/tenant-agent/probe-fetch.unit.test.ts` - unit tests of
  that helper with an injected fake `fetch` and a zero delay.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the agent's retrying probe helper

Create `apps/guest-communication-agent/tests/tenant-agent/probe-fetch.ts`:

- Header comment (one or two lines, a landmine, no history): the local stack probes run while
  other suites load the same local Supabase, so a single short timeout skips (or, under
  `REQUIRE_LOCAL_STACK=1`, fails) on a stack that is up; each probe retries before giving up.
- Export constants `PROBE_ATTEMPTS = 3`, `PROBE_TIMEOUT_MS = 5_000`, `PROBE_RETRY_DELAY_MS = 1_000`
  (keep them module-private if knip flags unused exports; only export what the test imports).
- Export:
  ```ts
  type ProbeOptions = {
    attempts?: number;
    timeoutMs?: number;
    delayMs?: number;
    fetchImpl?: typeof fetch;
  };
  export async function probeFetch(
    url: string,
    init: RequestInit = {},
    options: ProbeOptions = {},
  ): Promise<Response>;
  ```
  - Loop `attempt` from 1 to `attempts`: call
    `fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })`. If it resolves with
    `response.ok`, return the response. Otherwise remember the failure (the thrown error, or
    `new Error(\`HTTP ${response.status}\`)`).
  - Between attempts (not after the last) wait `delayMs` (`await new Promise((r) => setTimeout(r, delayMs))`).
  - After the last attempt throw the remembered failure (an `Error`).
  - Never log the URL or any header value.
- Defaults: `fetchImpl = fetch`, the three constants above.

### 2. Use it in `probeLocalServiceStack()`

In `apps/guest-communication-agent/tests/outbox/local-service-stack.ts`:

- Import `probeFetch` from `../tenant-agent/probe-fetch` (same relative style as the existing
  `requireReadyWhenFlagged` import).
- Replace `await fetch(\`${status.API_URL}/auth/v1/health\`, { signal: AbortSignal.timeout(2000) });`
  with `await probeFetch(\`${status.API_URL}/auth/v1/health\`);`, inside the same `try`, same
`catch`returning`{ ready: false, reason: "the local Supabase API is not reachable" }`.
- No other change (status read, local URL check, return shape, `localServiceStack()` untouched).

### 3. Use it in `probeLocalAgentStack()`

In `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts`:

- Import `probeFetch` from `./probe-fetch`.
- Split the current `try` so transport and the `kid` check stay distinct:
  ```ts
  let jwks: { keys?: { kid?: string }[] };
  try {
    const response = await probeFetch(`${status.API_URL}/auth/v1/.well-known/jwks.json`);
    jwks = (await response.json()) as { keys?: { kid?: string }[] };
  } catch {
    return { ready: false, reason: "the local JWKS is not reachable" };
  }
  if (!(jwks.keys ?? []).some((published) => published.kid === key.kid)) {
    return {
      ready: false,
      reason:
        "the running stack does not publish the local key's kid; restart it (yarn supabase stop && yarn supabase start)",
    };
  }
  ```
  Reason strings must stay byte-identical to today's.

### 4. Unit test the agent helper

Create `apps/guest-communication-agent/tests/tenant-agent/probe-fetch.unit.test.ts` (Vitest,
modelled on `require-local-stack.unit.test.ts`; no real network, `delayMs: 0`):

- "returns the first ok response without retrying": fake fetch resolves `new Response("ok", { status: 200 })`; expect the response back and exactly 1 call.
- "retries a thrown fetch and returns the next ok response": first call rejects with
  `new DOMException("The operation was aborted due to timeout", "TimeoutError")`, second resolves
  200; expect ok and 2 calls. (This is the issue's flake: today a single timeout ends the probe.)
- "retries a non-ok response": first resolves `new Response("", { status: 503 })`, second 200;
  expect ok and 2 calls.
- "throws after the last attempt": always rejects; `await expect(probeFetch(url, {}, { attempts: 3, delayMs: 0, fetchImpl })).rejects.toThrow()` and exactly 3 calls.
- "passes the init through with an abort signal": assert the fake received the caller's
  `headers` and a `signal` that is an `AbortSignal`.
- "defaults to at least 3 attempts and a timeout of at least 5000 ms": import the exported
  constants (if exported) and assert `PROBE_ATTEMPTS >= 3`, `PROBE_TIMEOUT_MS >= 5000`, so a later
  edit back to a single 2000 ms shot fails a test.

### 5. Harden the web probe the same way

In `apps/web/tests/integration/local-supabase.ts` (apps cannot import each other's test code, so
this is a small local copy of the same logic; keep it identical in behaviour):

- Add an exported `probeFetch(url, init = {}, options = {})` with the same contract, defaults
  (3 attempts, 5000 ms timeout, 1000 ms delay) and injected `fetchImpl` as step 1, placed above
  `localSupabase()`, with a one-line comment stating why it retries.
- In `localSupabase()` replace the `fetch(..., { headers: { apikey: stack.anonKey }, signal: AbortSignal.timeout(2000) })`
  plus `health.ok ? stack : null` with:
  ```ts
  try {
    await probeFetch(`${stack.url}/auth/v1/health`, { headers: { apikey: stack.anonKey } });
    return stack;
  } catch {
    return null;
  }
  ```
- Nothing else in the file changes (`skipOrFail`, `readOtp`, `loginWithOtp`, Mailpit helpers).
- Do not touch `src/`; the service role key is not involved.

### 6. Unit test the web helper

In `apps/web/tests/integration/local-supabase.unit.test.ts`, import `probeFetch` alongside
`readOtp, skipOrFail` and add a `describe("probeFetch")` block with the same cases as step 4
(first ok without retry; thrown timeout then ok; 503 then ok; throws after 3 attempts; passes
`headers` and a `signal` through). Use `delayMs: 0` and a `vi.fn()` fake fetch.

### 7. Update the docs

- `apps/guest-communication-agent/AGENTS.md`, "Integration tests": add one bullet:
  the stack probes (`localAgentStack()`, `localServiceStack()`) go through `probeFetch`
  (`tests/tenant-agent/probe-fetch.ts`, 3 attempts of 5 s); never call a bare `fetch` with a short
  timeout in a new probe, or a loaded machine fails CI under `REQUIRE_LOCAL_STACK=1`.
- `apps/web/AGENTS.md`: extend the `skipOrFail` bullet: `localSupabase()` probes the stack through
  `probeFetch` (retries), never a single short-timeout fetch.
- `apps/web/app_docs/integration-test-fixture.md`, "CI": add one sentence: the stack probes in
  both apps retry (3 attempts, 5 s each) so a slow answer from the shared runner's stack is not
  read as a missing stack.
- No em-dashes anywhere. Run prettier on the edited markdown.

### 8. Run the validation commands

Run every command in `Validation Commands`, in order. Then run the issue's verification loop:
`yarn supabase start`, and the `REQUIRE_LOCAL_STACK=1 REQUIRE_OTP_CODE=1` test command three times
in a row; all three must pass with zero `skipped:` lines and zero `REQUIRE_LOCAL_STACK=1` errors.

## Test Coverage

- `apps/guest-communication-agent/tests/tenant-agent/probe-fetch.unit.test.ts` (`*.unit.test.ts`,
  Vitest): proves a probe that times out or gets a non-ok answer once is retried and succeeds, and
  that the defaults stay at 3 attempts of at least 5000 ms. Nothing catches this today: the probe
  is a bare one-shot `fetch` with a 2000 ms timeout, and the only symptom is an intermittent skip
  or CI failure. These tests fail without the change (the module does not exist; a one-shot
  implementation fails the retry cases).
- `apps/web/tests/integration/local-supabase.unit.test.ts`, new `probeFetch` block
  (`*.unit.test.ts`, Vitest, node project): the same guarantee for the web probe.
- The existing `*.integration.test.ts` suites in both apps, run under `REQUIRE_LOCAL_STACK=1`
  several times in a row, are the end-to-end check that the stack is detected as ready under
  parallel load (step 8). No pgTAP test: nothing under `supabase/` changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - the helper and both stack modules type-check (Response, RequestInit, typeof fetch).
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint rules of both apps (security plugin, no-secrets) hold for the new code.
- `yarn prettier --check .` - formatting of the new and edited `.ts` and `.md` files.
- `yarn knip` - no unused export or file from the new helper and its constants.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - the new unit tests pass and nothing else regresses.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps still build (test files are outside the build, this guards against accidental imports).
- `yarn supabase start` - local stack up (idempotent) for the integration run; local Docker only.
- `REQUIRE_LOCAL_STACK=1 REQUIRE_OTP_CODE=1 yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent --force` - run three times in a row; every run passes with no skipped integration suite. This is the issue's own verification.

## Notes

- Why 3 x 5000 ms plus 1000 ms pauses instead of one 10000 ms timeout: a retry also covers a
  refused connection or a 502/503 from Kong while GoTrue is momentarily busy, which a longer single
  timeout does not; and no single attempt waits longer than 5 s.
- The probes run at module top level, so Vitest's `testTimeout` / `hookTimeout` do not apply; the
  worst case (about 17 s per probe, only on a hung stack) slows a broken run, never a healthy one.
- `readStatusEnv()` (`yarn supabase status`, 20 s timeout) is not part of the flake and is left
  alone.
- The duplicated helper in `apps/web` is deliberate: the two apps share no test package, and
  `apps/web/AGENTS.md` keeps test helpers inside the app. Keep both copies behaviourally identical.
- If the step 8 loop still shows a skip, record the exact reason line; do not raise limits further
  without understanding which probe failed.
- Commit scope: this touches two workspaces, so the commit has no scope (for example
  `chore: retry the local stack health probes in integration tests`).
