# Bug: Eval gate follow-ups: the floor fails on noise for 9-run rows, malformed baseline rows pass, p rounding

## Metadata

issue_number: `132`
adw_id: `4871efb2`
issue_json: `{"number":132,"title":"Eval gate follow-ups: the 20 point floor fails on noise for 9-run rows, malformed baseline rows pass, p rounding","body":"Follow-ups from the code review of PR #131 (issue #125). (1) The 20 point floor still fails on noise for rows with 9 runs: the floor should fire only when p is also below a looser level, tests 6/9 vs 4/9 passes (p 0.171), 9/9 vs 3/9 fails, 24/24 vs 18/24 fails; update the How --check decides doc section and the help text. (2) A malformed baseline row passes silently: validate the shape when the baseline is read and exit 2 with a clear message naming the row. (3) p is rounded only for display: print four decimals when p is within 0.001 of the threshold, or print < 0.05 explicitly. Rules: no em-dashes, no paid runs, tests use fixed numbers."}`

## Bug Description

Three defects in the `--check` baseline gate of the tenant agent eval suite
(`apps/guest-communication-agent/evals/tenant-agent/`), all found in the review of PR #131.

1. **The floor fails on noise for 9-run rows.** `judgeRow` (`scoring.ts:327`) fails any row whose
   delta is `<= -FLOOR_DROP` (20 points) whatever p is. On a 9-run row two extra failures are a
   22.2 point drop, so `host_answer` going from 6/9 to 4/9 is `FAIL (floor)` although p is 0.171.
   Simulated against the committed `evals/baseline.json` (true rate = baseline rate, binomial),
   one `--repeat 3 --check` run on an unchanged agent fails 22.2 percent of the time:
   `host_answer` 14.5 percent, `injection_kb` 6.9 percent, `ambiguity` 1.4 percent.
   Expected: a two-run wobble on a small row passes; a real collapse still fails.
2. **A malformed baseline row passes silently.** `readBaseline` (`report.ts:152-155`) is a bare
   `JSON.parse(...) as Baseline`. A hand-edited row `{"passRate": 100}` has `runs` and `passed`
   undefined, so `before.runs < MIN_RUNS` is `undefined < 6`, false; p is NaN; `NaN < ALPHA` is
   false; the row is `ok` unless the floor trips, and the table prints `undefined/24` and `NaN`.
   Expected: exit 2 with a clear message naming the row.
3. **p is rounded only for display.** `checkSummary` (`scoring.ts:390`) and the table
   (`report.ts:119`) print `p.toFixed(3)`. A p of 0.0496 prints `p 0.050 < 0.05` next to
   `FAIL (p < 0.05)`, which reads as a contradiction. Expected: the printed p makes the decision
   visible.

## Problem Statement

The gate must (a) not fail an unchanged agent about one run in four, (b) refuse a baseline whose
rows cannot be compared instead of treating them as passing, and (c) print a p that agrees with
the outcome next to it.

## Solution Statement

1. Add `FLOOR_ALPHA = 0.1` in `scoring.ts`. The floor fires only when
   `delta <= -FLOOR_DROP && p < FLOOR_ALPHA`; the `p < ALPHA` rule is unchanged and still runs
   after it. The issue suggests 0.2, but its own required test (6/9 vs 4/9 passes, p 0.171) needs
   a level at or below 0.171, and at 0.2 the simulated noise failure rate stays at exactly 22.2
   percent (every noise floor failure on the baseline rows has p between 0.1 and 0.2). At 0.1:
   6/9 vs 4/9 (p 0.171) and 8/9 vs 6/9 (p 0.128) pass, 6/6 vs 6/8 (p 0.093, existing floor test)
   still fails by the floor, and the full check's noise failure rate drops to 7.5 percent (what is
   left is mostly the `p < 0.05` rule's own 5 percent alpha). See Notes for the table.
2. Add `parseBaseline(raw: unknown, source: string): Baseline` in `report.ts` and call it from
   `readBaseline`. It throws an `Error` whose message names the file and the row (for example
   `evals/baseline.json: category.host_answer must be a rate from 0 to 100 or { passRate, passed, runs } with whole runs >= 1 and 0 <= passed <= runs; got {"passRate":100}`).
   In `cli.ts`, catch that error around `readBaseline()`, print the message, and `process.exit(2)`
   (exit 2 is the documented "bad usage or setup" code).
3. Add `formatP(p: number): string` in `scoring.ts`: four decimals when p is within 0.001 of
   `ALPHA` or of `FLOOR_ALPHA`, else three. Use it in `checkSummary` and in the report table.

## Steps to Reproduce

No paid run is needed; the defects reproduce with fixed numbers through the exported functions.

1. Floor noise: `compareToBaseline` with baseline golden `{ passRate: 66.7, passed: 6, runs: 9 }`
   and a current golden of 4/9 gives `status: "fail", reason: "floor"`, `p` about 0.171.
2. Malformed row: write `{"model":"m","repeat":3,"updatedAt":null,"categories":{"golden":{"passRate":100}},"metrics":{}}`
   to a temp file, `readBaseline(file)` returns it without error, and
   `compareToBaseline(<golden 23/24>, thatBaseline)` gives `ok: true` with `p` NaN and
   `baselineRuns` undefined.
3. p display: `checkSummary` on a comparison whose failed row has `p: 0.0496, reason: "significant"`
   returns `... (p 0.050 < 0.05)`.

The new unit tests below encode each of these and fail on the current code.

## Root Cause Analysis

1. `judgeRow` treats `FLOOR_DROP` as an absolute rule. On 9 runs the smallest step is 11.1 points,
   so two failures cross the 20 point floor; the floor was meant to backstop the z-test's weak
   normal approximation at small n, but as written it overrides the z-test entirely on exactly
   those rows. Gating the floor on a looser p keeps it as a backstop for a real collapse (whose p
   is small) without firing on a wobble (whose p is well above 0.1).
2. `readBaseline` trusts the JSON with a type assertion, and every comparison in `judgeRow` is
   written so that `undefined` and `NaN` evaluate to "not failing". Nothing between the file and
   the comparison checks the shape. Validation belongs at the read, where the row name and the
   file are known and the run can stop before any paid model call.
3. Display uses fixed `toFixed(3)` while the decision uses the unrounded p; near the threshold the
   rounding crosses it.

## Relevant Files

Use these files to fix the bug:

- `apps/guest-communication-agent/evals/tenant-agent/scoring.ts` - `judgeRow`, `MIN_RUNS`,
  `FLOOR_DROP`, `ALPHA`, `compareToBaseline`, `checkSummary`. Gets `FLOOR_ALPHA`, the gated floor
  and `formatP`.
- `apps/guest-communication-agent/evals/tenant-agent/report.ts` - `readBaseline`, the comparison
  table (`row.p.toFixed(3)`) and `STATUS_LABELS`. Gets `parseBaseline` and uses `formatP`.
- `apps/guest-communication-agent/evals/tenant-agent/cli.ts` - `USAGE` help text naming the
  floor rule, the `readBaseline()` call, exit codes. Help text update and exit 2 on a malformed
  baseline.
- `apps/guest-communication-agent/evals/tenant-agent/types.ts` - `Baseline` and `BaselineRow`
  (shape that `parseBaseline` checks). Read only.
- `apps/guest-communication-agent/evals/baseline.json` - the committed baseline; must still parse.
  Read only.
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` - the
  `compareToBaseline` describe block where the new tests go.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - "How `--check`
  decides" (rules list and example table) and the `--check` option text; documented per
  `docs/conditional-docs.md` ("When reading or updating `evals/baseline.json`").
- `apps/guest-communication-agent/AGENTS.md` - workspace rules (read before implementing).
- `docs/conditional-docs.md` - index; the existing entry for `tenant-agent-offline-evals.md`
  already covers this change, no new entry needed.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Gate the floor on a looser p (`scoring.ts`)

- Add `export const FLOOR_ALPHA = 0.1;` next to `ALPHA`.
- In `judgeRow`, change the floor condition to `delta <= -FLOOR_DROP && p < FLOOR_ALPHA`. Keep the
  order: too few runs, then floor, then `p < ALPHA`, then ok.
- Rewrite the comment above `MIN_RUNS` to state the new rule order: a drop of `FLOOR_DROP` points
  or more fails only when p is also below `FLOOR_ALPHA`, so a two-run wobble on a 9-run row
  (22.2 points, p about 0.17) passes while a collapse fails.

### 2. Print p so the decision is visible (`scoring.ts`, `report.ts`)

- Add `export function formatP(p: number): string` in `scoring.ts`: return `p.toFixed(4)` when
  `Math.abs(p - ALPHA) < 0.001 || Math.abs(p - FLOOR_ALPHA) < 0.001`, else `p.toFixed(3)`.
- In `checkSummary`, replace `(row.p ?? 1).toFixed(3)` with `formatP(row.p ?? 1)`.
- In the floor reason of `checkSummary`, also show p so the gated rule is visible:
  `${row.name} (drop ${(-row.delta).toFixed(1)} >= ${FLOOR_DROP} points, p ${formatP(row.p ?? 1)} < ${FLOOR_ALPHA})`.
  Update the expected summary string in the existing test
  "shows runs, p and status, and names each failed row and why" to
  `metric.mustSearchRate (drop 25.0 >= 20 points, p 0.093 < 0.1)`.
- In `report.ts`, import `formatP` and replace `row.p.toFixed(3)` in the table with `formatP(row.p)`.

### 3. Validate the baseline shape on read (`report.ts`, `cli.ts`)

- In `report.ts`, add `export function parseBaseline(raw: unknown, source: string): Baseline`:
  - `raw` must be a plain object; `repeat` an integer >= 1; `model` and `updatedAt` a string or
    null; `categories` and `metrics` plain objects. Otherwise throw
    `` `${source}: <field> must be ...` ``.
  - Each entry of `categories` (named `category.<key>`) and `metrics` (named `metric.<key>`) must
    be either a finite number from 0 to 100 (old format, still accepted) or an object with
    finite `passRate` from 0 to 100, integer `runs` >= 1 and integer `passed` with
    `0 <= passed <= runs`. Otherwise throw
    `` `${source}: ${name} must be a rate from 0 to 100 or { passRate, passed, runs } with whole runs >= 1 and 0 <= passed <= runs; got ${JSON.stringify(value)}` ``.
  - Return `raw as Baseline` once checked. No new dependency (no zod); a few small helper
    checks inline.
- Change `readBaseline(file = BASELINE_PATH)` to
  `return parseBaseline(JSON.parse(await readFile(file, "utf8")), path.relative(process.cwd(), file) || file);`
  (or simply `file`; keep the message naming the file and the row).
- In `cli.ts`, wrap `await readBaseline()` (only when `options.check`) in `try/catch`: on error,
  `console.error(error instanceof Error ? error.message : String(error)); process.exit(2);`.
  A JSON syntax error then also exits 2 with its message. This runs before any model call.

### 4. Update the help text (`cli.ts`)

- Change the `USAGE` tail to say the floor needs p too, using the constants, for example:
  `--check fails a row whose drop is significant (one-sided two-proportion test, p < ${ALPHA}) or ${FLOOR_DROP} points or more with p < ${FLOOR_ALPHA}; rows under ${MIN_RUNS} runs are reported as too few runs`.
  Import `FLOOR_ALPHA`.

### 5. Add the unit tests (`tests/evals/tenant-agent-suite.unit.test.ts`)

In the `compareToBaseline` describe block (fixed numbers only, no model calls):

- "passes a two-run wobble on 9 runs past the floor (6/9 vs 4/9)": `onlyRow([6, 9], [4, 9])`,
  `comparison.ok` true, `row.status` `"ok"`, `row.delta` `-22.2`, `row.p` close to 0.171 (2
  digits). Fails on the current code (`FAIL (floor)`).
- "passes 8/9 vs 6/9 (p 0.128)": status `"ok"`. Fails on the current code.
- "fails a collapse on 9 runs (9/9 vs 3/9)": `comparison.ok` false, `row.reason` `"floor"`,
  `row.p` below 0.01.
- "fails a 25 point drop on 24 runs (24/24 vs 18/24)": `comparison.ok` false, `row.reason`
  `"floor"`, `row.p` below 0.01.
- Rename the existing "fails a drop of 20 points or more by the floor whatever p is (6/6 vs 6/8)"
  to "... by the floor when p is below 0.1 (6/6 vs 6/8)" and add `expect(row.p).toBeLessThan(0.1)`.
- Import `formatP` and `FLOOR_ALPHA` from scoring; test `formatP(0.0496)` is `"0.0496"`,
  `formatP(0.0504)` is `"0.0504"`, `formatP(0.0996)` is `"0.0996"`, `formatP(0.018)` is `"0.018"`.
- "names p in four decimals next to the threshold": build a `Comparison` literal with one row
  `{ name: "category.golden", baseline: 100, current: 90, delta: -10, baselineRuns: 24, currentRuns: 24, p: 0.0496, status: "fail", reason: "significant" }`
  and expect `checkSummary(...)` to be
  `"Baseline check: FAILED: category.golden (p 0.0496 < 0.05)"`; also `formatReport(fullReport(golden(20, 24)), thatComparison)`
  contains `0.0496`. Fails on the current code (`0.050`). Export `Comparison` is already a type
  export; use `import type`.

New describe block "parseBaseline / readBaseline" (import `parseBaseline`, `readBaseline` from
report; reuse `mkdtemp`, `tmpdir`, `rm` already imported):

- The committed baseline parses: `await readBaseline()` resolves and has `repeat` 3.
- `parseBaseline({ model: "m", repeat: 3, updatedAt: null, categories: { golden: { passRate: 100 } }, metrics: {} }, "b.json")`
  throws an error matching `/b\.json: category\.golden must be/` and containing `{"passRate":100}`.
  Fails on the current code (no validation exists; `readBaseline` of that file resolves).
- A metric row with `passed > runs` (`{ passRate: 100, passed: 7, runs: 6 }`) throws naming
  `metric.mustSearchRate`.
- An old-format number row (`{ golden: 100 }`) is accepted; `{ golden: "100" }` and
  `{ golden: 120 }` throw.
- A missing `repeat` throws naming `repeat`.
- `readBaseline` on a temp file holding the malformed baseline rejects with the row name.

### 6. Update the docs (`app_docs/tenant-agent-offline-evals.md`)

- In "How `--check` decides", rule 3 becomes: a drop of 20 points or more (`FLOOR_DROP`, on the
  delta rounded to 0.1) with p below 0.1 (`FLOOR_ALPHA`): `FAIL (floor)`. Add one sentence why:
  on 9 runs two extra failures are already a 22.2 point drop with p about 0.17, and the
  committed baseline failed an unchanged agent about one full check in five that way; the gated
  floor still catches a collapse (9/9 to 3/9, p 0.001). Name `FLOOR_ALPHA` in the constants list
  of the section intro.
- Update the example table: change the 6/6 vs 6/8 outcome to `FAIL (floor), p 0.09 is above 0.05 but below 0.1`;
  add rows `6/9 | 4/9 | -22.2 | 0.17 | ok, past the floor but p above 0.1`,
  `9/9 | 3/9 | -66.7 | 0.001 | FAIL (floor)` and `24/24 | 18/24 | -25.0 | 0.004 | FAIL (floor)`.
- Add a short paragraph: p prints three decimals, four when within 0.001 of 0.05 or 0.1, so a
  printed p never contradicts the status next to it.
- Add that `--check` validates `evals/baseline.json` before any model call and exits 2 naming
  the malformed row (also in the `--check` option bullet near line 44 and the exit code line).
- Update the `--check` option bullet text if it restates the floor rule.
- No em-dashes anywhere.

### 7. Run the validation commands

- Run every command in `Validation Commands` below and fix anything that fails.

No browser coverage: the change is confined to `apps/guest-communication-agent`, a webhook
service the profile marks as never started by ADW, and touches only an offline CLI script with
no UI.

## Test Coverage

Unit layer (`*.unit.test.ts`, Vitest), in
`apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts`:

- `compareToBaseline` 6/9 vs 4/9 and 8/9 vs 6/9 pass, 9/9 vs 3/9 and 24/24 vs 18/24 fail by the
  floor: catches the floor failing on noise again (the first two fail on the unfixed code).
- `parseBaseline` / `readBaseline` reject `{"passRate": 100}` and `passed > runs` with the row
  name, accept the committed baseline and old-format numbers: catches a malformed row passing
  silently (fails on the unfixed code, where no validation exists).
- `formatP` and `checkSummary` with p 0.0496 print `0.0496`: catches p rounding across the
  threshold (fails on the unfixed code, which prints `0.050`).

The CLI's exit 2 itself is not unit tested: `cli.ts` requires `OPENROUTER_API_KEY` before it
reads the baseline and is never run by the test phase (paid). The thrown message it prints is
what the tests pin.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` - before the fix (after adding
  only the tests in step 5) the new tests fail; after the fix all pass, including the offline
  smoke run.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new exports and the
  `Comparison` literal type-check.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules (security plugin
  on `readFile`, no-secrets).
- `yarn prettier --check .` - formatting of code, plan and doc.
- `yarn knip` - `formatP`, `FLOOR_ALPHA` and `parseBaseline` are all used (tests are knip entries).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the app still builds.
- `grep -rn $'\xe2\x80\x94' apps/guest-communication-agent/evals apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md apps/guest-communication-agent/tests/evals specs/issue-132-adw-4871efb2-sdlc_planner-eval-gate-floor-baseline-shape-p-display.md` - returns nothing (no em-dashes).

No database command: nothing under `supabase/` changes. Never run `yarn workspace guest-communication-agent eval` (paid).

## Notes

- **Why `FLOOR_ALPHA` is 0.1, not the 0.2 the issue suggests.** The issue's own acceptance test
  "6/9 vs 4/9 passes (p 0.171)" cannot hold with a 0.2 gate (0.171 < 0.2 would still fail).
  Probability that one `--repeat 3 --check` on an unchanged agent fails, simulated exactly
  (binomial over every row of the committed `evals/baseline.json`, same z-test as `scoring.ts`):

  | floor gate       | any row fails | host_answer (6/9) | injection_kb (8/9) | ambiguity (11/12) |
  | ---------------- | ------------- | ----------------- | ------------------ | ----------------- |
  | none (current)   | 22.2%         | 14.5%             | 6.9%               | 1.4%              |
  | p < 0.2          | 22.2%         | 14.5%             | 6.9%               | 1.4%              |
  | p < 0.15         | 12.9%         | 4.2%              | 6.9%               | 1.4%              |
  | p < 0.1 (chosen) | 7.5%          | 4.2%              | 1.2%               | 1.4%              |

  p values used by the tests: 6/9 vs 4/9 0.1714, 8/9 vs 6/9 0.1284, 9/9 vs 7/9 0.0668 (still
  fails by the floor), 9/9 vs 3/9 0.0013, 24/24 vs 18/24 0.0044, 6/6 vs 6/8 0.0929.
  Call out this choice in the PR description.

- `parseBaseline` does not check that `passRate` agrees with `passed / runs`; `--update-baseline`
  always writes consistent rows and the issue scope is missing or invalid fields.
- No new dependency.
- Commit scope: `guest-communication-agent` (the spec file alone has no scope).
