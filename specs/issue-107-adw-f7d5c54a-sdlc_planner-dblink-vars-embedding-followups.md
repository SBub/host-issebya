# Bug: dblink connection variables, paid vs cached embedding count, shared in-flight embeddings

## Metadata

issue_number: `107`
adw_id: `f7d5c54a`
issue_json: `{"number":107,"title":"Follow-ups from #91 and #98: dblink connection variables, paid vs cached embedding count, shared in-flight embeddings"}`

## Bug Description

Three small follow-ups from the reviews of PR #101 (issue #91) and PR #103 (issue #98):

1. **dblink tests read client connection variables.** The `supabase/tests/*_concurrent.test.sql`
   files build the dblink connection string from `PGHOST`, `PGPORT` and `PGPASSWORD`. Those
   variables say how the psql/pg_prove client reaches the database, but `dblink_connect` opens its
   connection from inside the database container. A developer who has `PGHOST=127.0.0.1
PGPORT=54532` exported (a normal setup to reach the local stack from the host) makes dblink try
   `127.0.0.1:54532` inside the container, which is refused, and the test fails.
   Expected: dblink uses its own variables and otherwise the container alias
   `supabase_db_host-issebya`, port 5432, password `postgres`.
   The issue says "three files"; there are four on `develop` and all four share the block:
   `outbox_claim_concurrent`, `reserve_reply_concurrent`, `stripe_event_concurrent`,
   `price_period_concurrent`. All four are fixed.

2. **The offline eval report mixes paid and cached embedding calls.** The fixture store memoises
   KB-entry embeddings per case run, so every searching run records one `embedding` llm call per KB
   entry, most of them free disk-cache hits (`inputTokens: 0`, `costUsd: 0`). The report line
   "N embedding calls" grows with `--repeat` while the cost does not, so the number does not say
   what was paid for. Expected: the report also shows how many embedding calls were paid.

3. **Parallel case runs can pay for the same embedding more than once.** `createCachedEmbedText`
   in `evals/tenant-agent/embedding.ts` checks the disk cache, misses, and calls the provider. Two
   concurrent calls for the same text (pool concurrency 4, cold cache, same unit's KB entries)
   both miss and both pay. Expected: one provider call per distinct text per process; concurrent
   callers share the in-flight request.

## Problem Statement

- The dblink header in four pgTAP files conflates client-side and server-side connection
  settings.
- `Usage` in the offline eval has no count of paid embedding calls, and the Cost section of
  `app_docs/tenant-agent-offline-evals.md` explains a number that is not a cost signal.
- `createCachedEmbedText` has a check-then-act race between the disk-cache read and the provider
  call.

## Solution Statement

1. In each of the four `*_concurrent.test.sql` files, replace `\getenv ... PGHOST/PGPORT/PGPASSWORD`
   with `\getenv dblink_host DBLINK_HOST`, `\getenv dblink_port DBLINK_PORT`,
   `\getenv dblink_password DBLINK_PASSWORD`, keep the existing `\if` fallbacks
   (`supabase_db_host-issebya`, `5432`, `postgres`), and rewrite the comments (the LANDMINE
   paragraph and the "connection string" comment) to say dblink connects from inside the db
   container, so it never reads the client's `PG*` variables. These are test files, not
   migrations: no applied migration is touched.
2. Add `paidEmbeddingCalls: number` to `Usage` (`evals/tenant-agent/types.ts`), count it in
   `sumUsage` (`evals/tenant-agent/runner.ts`) as embedding calls with `(call.inputTokens ?? 0) > 0`,
   print it in the usage line of `formatReport` (`evals/tenant-agent/report.ts`), e.g.
   `N embedding calls (P paid)`, and update the "Reading the report" and "Cost" sections of
   `app_docs/tenant-agent-offline-evals.md`.
3. In `createCachedEmbedText`, keep a `Map<string, Promise<number[]>>` of in-flight requests keyed
   by the cache key, created once per `createCachedEmbedText` call (the CLI creates one per
   suite). The first caller for a key starts `embed(value)` plus the cache write, registers the
   embedding promise, and returns the full paid `EmbeddingResult`. A concurrent caller for the same
   key awaits the registered promise and returns a cache-hit shaped result (`inputTokens: 0`,
   `costUsd: 0`, `model: EMBEDDING_MODEL`), so paid tokens and cost are counted once and
   `paidEmbeddingCalls` stays honest. The entry is deleted in a `finally` when the request settles,
   so a failed request rejects every waiter and a later call retries; after a success the disk
   cache serves later calls.

## Steps to Reproduce

1. Item 1 (needs the local stack running, `yarn supabase start`, and a host `psql`; local Docker
   only, rolled back):
   ```sh
   PGHOST=127.0.0.1 PGPORT=54532 PGUSER=postgres PGPASSWORD=postgres PGDATABASE=postgres \
   psql -v ON_ERROR_STOP=1 <<'SQL'
   \getenv dblink_host PGHOST
   \getenv dblink_port PGPORT
   \getenv dblink_password PGPASSWORD
   \if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
   \if :{?dblink_port} \else \set dblink_port 5432 \endif
   \if :{?dblink_password} \else \set dblink_password postgres \endif
   \set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password
   begin;
   create extension if not exists dblink with schema extensions;
   select extensions.dblink_connect('probe', :'dblink_conn');
   rollback;
   SQL
   ```
   Before the fix (the header as in the test files) `dblink_connect` fails with a connection
   refused to `127.0.0.1:54532`. With the fixed header (`DBLINK_*` variables) and the same `PG*`
   exports it connects to the container alias and succeeds.
2. Item 2: run `yarn workspace guest-communication-agent eval --repeat 3` twice with a warm cache
   (costs money, do not run in ADW): the second run reports the same "embedding calls" count at
   about the cost of the reply model only. Offline, the suite unit test shows 18 embedding calls
   with no way to tell paid from free.
3. Item 3: call `createCachedEmbedText({ cacheDir: <empty tmp dir>, embed: fake })` twice with the
   same text via `Promise.all`; `fake` is called twice.

## Root Cause Analysis

1. The header was written assuming `supabase test db` always sets `PGHOST` to the container alias
   for pg_prove. That holds for the CLI, but the same names are the standard libpq client
   variables, so any other value (a developer's host exports, a psql run from the host) leaks into
   a connection that is made from a different network namespace (the db container).
2. `sumUsage` counts every llm call with `purpose === "embedding"`, and the fixture store records a
   call per KB entry per searching run by design (issue #98), so cache hits and paid calls are
   summed into one number. Cache hits are already distinguishable: they return `inputTokens: 0`,
   real calls return the provider token count, keyword embeddings return `null`.
3. `cachedEmbedText` is `read cache -> miss -> embed -> write cache` with no coordination between
   concurrent callers of the same closure; the `runPool` workers in `runner.ts` run case runs in
   parallel and the fixture store's memo is per case run, not shared.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: conventions (Yarn only, no em-dashes, commit
  scopes, never edit an applied migration).
- `apps/guest-communication-agent/AGENTS.md`: workspace conventions (comments only for landmines,
  stated once).
- `docs/conditional-docs.md`: index; the matching entries are
  `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` and, for the dblink
  tests, `supabase/app_docs/seasonal-prices.md` and `supabase/app_docs/plan-limits-cost-tracking.md`
  (they name the concurrent tests; no change expected there).
- `supabase/tests/outbox_claim_concurrent.test.sql`: canonical LANDMINE comment and dblink header
  (lines 1 to 26).
- `supabase/tests/reserve_reply_concurrent.test.sql`: dblink header (lines 11 to 20); its LANDMINE
  refers to `outbox_claim_concurrent.test.sql`.
- `supabase/tests/stripe_event_concurrent.test.sql`: LANDMINE and dblink header (lines 8 to 26).
- `supabase/tests/price_period_concurrent.test.sql`: LANDMINE and dblink header (lines 6 to 24).
- `.github/workflows/ci.yml`: runs `supabase test db` (line 76) without `DBLINK_*`, so CI uses the
  fallbacks, which equal what `PGHOST`/`PGPORT`/`PGPASSWORD` gave it before. No change.
- `apps/guest-communication-agent/evals/tenant-agent/embedding.ts`: `createCachedEmbedText`
  (lines 112 to 145), the in-flight fix.
- `apps/guest-communication-agent/evals/tenant-agent/types.ts`: `Usage` (line 173).
- `apps/guest-communication-agent/evals/tenant-agent/runner.ts`: `sumUsage` (lines 198 to 228).
- `apps/guest-communication-agent/evals/tenant-agent/report.ts`: usage line (line 84).
- `apps/guest-communication-agent/evals/tenant-agent/fixture-store.ts`: `embedOnce` (lines 111 to
  134), the per-run memo and its comment; read only, the comment stays true.
- `apps/guest-communication-agent/evals/tenant-agent/cli.ts`: wires `createCachedEmbedText()` once
  per suite (line 122); read only.
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts`: existing usage
  assertion (lines 180 to 192) and the home for the new tests.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`: "Reading the report"
  (lines 120 to 125) and "Cost" (lines 144 to 153).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. dblink header in the four concurrent pgTAP files

- In each of `outbox_claim_concurrent`, `reserve_reply_concurrent`, `stripe_event_concurrent` and
  `price_period_concurrent` (`supabase/tests/`), change the three `\getenv` lines to read
  `DBLINK_HOST`, `DBLINK_PORT`, `DBLINK_PASSWORD`. Keep the variable names `dblink_host`,
  `dblink_port`, `dblink_password`, the `\if` fallbacks and the `\set dblink_conn` line unchanged.
- Rewrite the "connection string" comment above the block, e.g.: "The dblink connection string.
  dblink connects from inside the db container, so it never reads the client's PGHOST, PGPORT or
  PGPASSWORD (a host export such as PGHOST=127.0.0.1 PGPORT=54532 would point it at the
  container itself). Override with DBLINK_HOST, DBLINK_PORT, DBLINK_PASSWORD; the defaults are this
  project's db container alias, 5432 and the local-only Supabase CLI password."
- In the LANDMINE paragraphs of `outbox_claim_concurrent`, `stripe_event_concurrent` and
  `price_period_concurrent`, replace "by the host `supabase test db` gives pg_prove in PGHOST (the
  container's network alias), with PGPASSWORD. When they are unset it defaults to" with wording
  that says it connects to the db container by its network alias, from `DBLINK_HOST` /
  `DBLINK_PASSWORD`, defaulting to `supabase_db_host-issebya` (from `project_id` in
  `supabase/config.toml`) and the local-only password `postgres`. `reserve_reply_concurrent`
  keeps its pointer to the outbox file's LANDMINE.
- No em-dashes; keep lines at the current width (about 100 columns).

### 2. Share in-flight embeddings in `createCachedEmbedText`

- In `evals/tenant-agent/embedding.ts`, inside `createCachedEmbedText` (outside the returned
  function), add `const inFlight = new Map<string, Promise<number[]>>();`.
- In `cachedEmbedText`, after computing `key` and `file`:
  - If `inFlight.get(key)` exists, `await` it and return
    `{ embedding, model: EMBEDDING_MODEL, inputTokens: 0, costUsd: 0 }` (same shape as a disk hit).
  - Otherwise keep the disk-cache read. The in-flight check must also be re-done after the
    awaited disk read (another caller may have registered meanwhile); simplest is to register
    before the disk read: create the request as one promise that does `read cache -> miss -> embed
-> write cache` and resolves to `{ result, paid }`, register its `.then(r => r.result.embedding)`
    in `inFlight` synchronously before the first `await`, and remove it in `.finally`. The owner
    returns `result` (paid, or the disk-hit shape); waiters return the disk-hit shape.
  - Avoid an unhandled rejection on the map entry when nobody waits (attach the waiters' await to
    the same promise the owner awaits, or add `.catch(() => {})` to a derived copy only).
- Add a one-line landmine comment: concurrent case runs share one request per key so a cold cache
  pays once.

### 3. Count paid embedding calls

- `evals/tenant-agent/types.ts`: add `paidEmbeddingCalls: number;` to `Usage` after
  `embeddingCalls`.
- `evals/tenant-agent/runner.ts` `sumUsage`: initialise `paidEmbeddingCalls: 0`; for an
  `embedding` call add 1 when `(call.inputTokens ?? 0) > 0`.
- `evals/tenant-agent/report.ts`: change the usage line to
  `${usage.embeddingCalls} embedding calls (${usage.paidEmbeddingCalls} paid)`.
- Check for other `Usage` literals (`grep -rn "embeddingCalls" apps/guest-communication-agent`)
  and add the field wherever the type requires it (e.g. a baseline or online-eval type, if any).

### 4. Tests (`tests/evals/tenant-agent-suite.unit.test.ts`)

- Update the existing "sums the usage of every model and embedding call" expectation with
  `paidEmbeddingCalls: 0` (keyword embeddings report `inputTokens: null`).
- Add a `describe("createCachedEmbedText", ...)` block using a fresh `mkdtemp` cache dir and a fake
  `embed` that counts calls, resolves after a deferred/tick, and returns
  `{ embedding: keywordEmbedding(value), model: "test/embed", inputTokens: 7, costUsd: 0.0001 }`:
  - "makes one provider call for two concurrent calls of the same text": `Promise.all` of two
    calls with the same text; expect 1 provider call, equal embeddings, and exactly one result
    with `inputTokens: 7` (the other `inputTokens: 0`, `costUsd: 0`).
  - "retries after a failed in-flight call": fake throws once; both concurrent calls reject; a
    third call makes a new provider call and succeeds.
  - "serves a later call from the disk cache": a sequential second call makes no provider call
    and returns `inputTokens: 0`.
- Add a test that the formatted report contains `(0 paid)` (in the existing "formats the report"
  needle list), and a `sumUsage`-level case through `runSuite`: run `golden-wifi-password` with
  `repeat: 2`, `concurrency: 2` and `embedText: createCachedEmbedText({ cacheDir: tmp, embed: fake })`;
  expect `paidEmbeddingCalls` to equal the number of distinct texts embedded (the query plus the
  unit's 6 KB entries; confirm the exact number against the fake's call count) while
  `embeddingCalls` counts every recorded call. Assert `paidEmbeddingCalls === fakeCalls`.

### 5. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`:
  - "Reading the report": say the usage line gives embedding calls and, in brackets, the paid ones
    (calls with input tokens above 0); cache hits and offline keyword embeddings are not paid.
  - "Cost": replace the last paragraph: KB-entry embeddings are recorded once per searching case
    run, so the embedding-call count grows with `--repeat`; the paid count is what costs money (a
    cold cache pays once per distinct text, concurrent case runs share an in-flight request; a
    warm cache pays nothing). Keep the baseline run figures as they are (they predate the paid
    count) and say so in one clause.
  - Add this spec to the spec links at the top, as the earlier follow-up specs are linked.
- No `docs/conditional-docs.md` change: no new doc.

### 6. Validation

- Run every command in `Validation Commands`.

No browser coverage: the change touches pgTAP test files and the `guest-communication-agent` eval
tooling, neither has a browser surface (the agent is a webhook service the profile says ADW never
starts).

## Test Coverage

- Vitest unit (`apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts`):
  "createCachedEmbedText makes one provider call for two concurrent calls of the same text" fails
  on the unfixed code (two provider calls) and catches a return of the in-flight race; the
  `runSuite` case with `paidEmbeddingCalls === fakeCalls` fails without the new field and catches
  paid cost being double counted by shared waiters.
- pgTAP (item 1): no new test. The four existing `*_concurrent.test.sql` files are the test, run by
  `yarn supabase test db`; they must keep passing with the fallbacks. A test that exports a bad
  `PGHOST` into the pg_prove container cannot be expressed in pgTAP or in the profile's layers, so
  the regression is covered by the manual reproduction in Steps to Reproduce.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `grep -n "getenv" supabase/tests/*_concurrent.test.sql`: every line reads a `DBLINK_*` variable,
  none reads `PGHOST`, `PGPORT` or `PGPASSWORD`.
- `grep -rn $'\xe2\x80\x94' supabase/tests apps/guest-communication-agent/evals apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md specs/issue-107-adw-f7d5c54a-sdlc_planner-dblink-vars-embedding-followups.md`:
  no em-dashes (expect no output).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent`: the new `Usage` field is
  set everywhere.
- `yarn turbo run lint --filter=./apps/guest-communication-agent`: lint.
- `yarn prettier --check .`: format.
- `yarn knip`: no dead code or unused export.
- `yarn turbo run test --filter=./apps/guest-communication-agent`: unit tests, including the new
  concurrency and paid-count tests (fail before steps 2 and 3, pass after).
- `yarn turbo run build --filter=./apps/guest-communication-agent`: build.
- `yarn supabase start`: local stack (idempotent).
- `yarn supabase db reset`: local only, rebuilds from `supabase/migrations/` and `seed.sql`.
- `yarn supabase test db`: all pgTAP files, including the four concurrent ones with the new header.
- Optional, when a host `psql` exists: the item 1 reproduction from Steps to Reproduce, with the
  new `DBLINK_*` header, succeeds while `PGHOST=127.0.0.1 PGPORT=54532` are exported.

## Notes

- No new dependency.
- Never run `yarn workspace guest-communication-agent eval` in ADW (real model, costs money); the
  offline smoke test inside `yarn turbo run test` covers the suite.
- Commits: `fix(db): ...` for the `supabase/tests` change and `fix(guest-communication-agent): ...`
  for the eval change, or one unscoped `fix:` for both. No `Co-Authored-By` line.
- The paid-call rule `inputTokens > 0` relies on the disk-cache hit and the shared waiter both
  returning `inputTokens: 0`, and on `embedText` reporting the provider token count; a provider
  that omits usage (`inputTokens: null`) is counted as unpaid, which matches its `costUsd` being
  unknown.
- The issue names three concurrent files; `develop` has four with the same block
  (`price_period_concurrent.test.sql` came with issue #96), so all four are changed.
