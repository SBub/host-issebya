# Chore: Eval release gate: replace the fixed 5 point tolerance with a sample-size aware test

## Metadata

issue_number: `125`
adw_id: `d56b7560`
issue_json: `{"number":125,"title":"Eval release gate: replace the fixed 5 point tolerance with a sample-size aware test","body":"The offline eval release gate (`eval --check`) fails when any category or metric drops more than `BASELINE_TOLERANCE = 5`points below`evals/baseline.json` (`evals/tenant-agent/scoring.ts`). With `--repeat 3`, most categories have 9 to 24 runs, so a single extra random failure moves a category by 4 to 11 points. In #109 four full paid runs (about USD 0.70) each failed the gate on noise in categories unrelated to the change, and the owner had to accept a run by hand. The gate cries wolf, so people will learn to ignore it. (see the issue for the full Change, Not in scope and Rules sections)"}`

## Chore Description

`yarn workspace guest-communication-agent eval --check` compares each category pass rate and each
rate metric with `evals/baseline.json` and fails when a row drops more than 5 points
(`BASELINE_TOLERANCE` in `apps/guest-communication-agent/evals/tenant-agent/scoring.ts`). With
`--repeat 3` a category has 9 to 24 runs, so one random failure moves it 4 to 11 points: the gate
fails on noise (four paid runs in #109).

Replace the fixed tolerance with a sample-size aware rule:

1. Baseline rows carry counts. `evals/baseline.json` rows become `{ "passRate", "passed", "runs" }`
   for every category and every rate metric; `--update-baseline` writes them. An old-format row
   (a bare number) is still read: `runs` = the current run's `runs` for that row,
   `passed` = `passRate * runs / 100` (may be fractional, the test accepts it), and the comparison
   reports a warning that suggests `--update-baseline`.
2. Statistical test, chosen: **one-sided two-proportion z-test (pooled), alpha 0.05**. Why this and
   not non-overlapping Wilson 90% intervals: it tests exactly the question asked ("is the current
   rate lower than the baseline rate?"), gives one p-value per row for the table, and uses both
   sample sizes. Non-overlap of two 90% intervals is a much stricter, undocumented effective alpha
   (well below 0.05), so it would hide real mid-size drops; the z-test is the standard, easy to
   explain choice. Its normal approximation is weak at small n, which is exactly what the
   "too few runs" rule and the 20 point floor cover.
3. Rule order per row (document it in code at `compareToBaseline`'s constants and in the doc):
   - missing on one side: skipped (unchanged behaviour);
   - fewer than 6 runs on either side (`MIN_RUNS = 6`): status `too few runs`, never fails. This
     takes precedence over the floor: with 3 runs one failure is a 33 point drop, so a floor there
     would reintroduce the noise the issue removes (today `metric.gateCodeSearchRate` has 3 runs);
   - drop of 20 points or more (`FLOOR_DROP = 20`, compare on the delta rounded to 0.1 as today):
     fails, reason `floor`, whatever p is;
   - else p < 0.05 (`ALPHA = 0.05`): fails, reason `significant`;
   - else ok.
4. The `--check` table gains `runs` (baseline runs / current runs, e.g. `24/24`) and `p` columns and
   a status column (`ok`, `too few runs`, `FAIL (floor)`, `FAIL (p < 0.05)`). The final line names
   the failed rows and why, e.g.
   `Baseline check: FAILED: category.golden (p 0.018 < 0.05), metric.mustSearchRate (drop 25.0 >= 20 points)`,
   or `Baseline check: ok`.
5. Unit tests with fixed numbers (below).
6. Docs: `app_docs/tenant-agent-offline-evals.md` (the `--check` option, "Reading the report",
   "Updating the baseline on purpose" / baseline section, and the "Known gap" section) and the
   `--check` help text (`USAGE` in `cli.ts`, plus the `check` input description in
   `.github/workflows/agent-evals.yml`, which also says "more than 5 points").

No paid run. The smoke test stays offline. No em-dashes anywhere.

Precomputed reference values (pooled z-test, one-sided p), for the tests:

| baseline | current    | delta | p (approx.) | outcome                          |
| -------- | ---------- | ----- | ----------- | -------------------------------- |
| 24/24    | 23/24      | -4.2  | 0.16        | ok                               |
| 9/9      | 8/9        | -11.1 | 0.15        | ok                               |
| 18/18    | 12/18      | -33.3 | 0.004       | FAIL (floor; p is also < 0.05)   |
| 24/24    | 20/24      | -16.7 | 0.018       | FAIL (p < 0.05), below the floor |
| 3/3      | 0/3        | -100  | n/a         | too few runs, ok                 |
| 6/6      | 6/8 (75.0) | -25.0 | 0.09        | FAIL (floor), p >= 0.05          |

When the pooled proportion is 0 or 1 the standard error is 0 and the two rates are equal: p = 1.
`normalCdf` is implemented in-file (Abramowitz and Stegun 7.1.26 erf approximation, error below
1.5e-7); no new dependency.

## Relevant Files

Use these files to resolve the chore:

- `apps/guest-communication-agent/evals/tenant-agent/scoring.ts` - `aggregate` (must also return
  the metric counts), `BASELINE_TOLERANCE` and `compareToBaseline` (replaced by the new rule),
  `ComparisonRow` / `Comparison` types.
- `apps/guest-communication-agent/evals/tenant-agent/types.ts` - `Metrics`, `Report`, `Baseline`
  (rows become count objects, old numbers still accepted).
- `apps/guest-communication-agent/evals/tenant-agent/report.ts` - `formatReport` (the comparison
  table and final line), `baselineFromReport` (writes the new rows), `readBaseline`.
- `apps/guest-communication-agent/evals/tenant-agent/runner.ts` - `runSuite` builds the `Report`
  from `aggregate`; it must carry the new metric counts.
- `apps/guest-communication-agent/evals/tenant-agent/cli.ts` - `USAGE` help text, prints the
  old-format warning.
- `apps/guest-communication-agent/evals/baseline.json` - committed baseline, old format today.
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` - the offline smoke
  test and the existing `compareToBaseline` tests (the 5 point tests are replaced).
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - the feature doc to
  update (matches the `docs/conditional-docs.md` condition "When reading or updating
  `evals/baseline.json`").
- `.github/workflows/agent-evals.yml` - the `check` input description says "more than 5 points".
- `apps/guest-communication-agent/AGENTS.md` - comment conventions (state a landmine once, no
  narrative comments).
- `src/judges/metrics.ts` (in the same app) - `percent` and `escalationRates`, reused, not changed.
- `docs/conditional-docs.md` - index; the existing offline-evals entry already covers this, only
  add a condition (see tasks).
- `knip.json` - `evals/tenant-agent/**/*.ts` is in the project: every new export must be used
  (by `cli.ts`, `report.ts` or the tests).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Types (`evals/tenant-agent/types.ts`)

- Add `export interface Proportion { passed: number; runs: number }`.
- Add `export type MetricCounts = Record<keyof Metrics, Proportion>` and a `metricCounts: MetricCounts`
  field on `Report` (keep `metrics` as is so the existing table and consumers do not change).
- Add `export interface BaselineRow { passRate: number; passed: number; runs: number }`.
- Change `Baseline.categories` to `Partial<Record<Category, BaselineRow | number>>` and
  `Baseline.metrics` to `Partial<Record<keyof Metrics, BaselineRow | number>>`, with a one-line
  comment: a bare number is the old format (rate only).

### 2. Metric counts in `aggregate` (`scoring.ts`) and `runSuite` (`runner.ts`)

- In `aggregate`, return `metricCounts` next to `metrics`:
  `mustSearchRate: { passed: searchedRuns.length, runs: mustSearchRuns.length }`,
  `gateCodeSearchRate: { passed: gateCodeSearched.length, runs: gateCodeRuns.length }`,
  `escalationPrecision: { passed: tp, runs: tp + fp }`, `escalationRecall: { passed: tp, runs: tp + fn }`.
- In `runner.ts`, put `metricCounts` into the `Report` it builds (follow how `metrics` is passed).
  Fix any test helper that builds a `Report` literal so typecheck passes.

### 3. The comparison (`scoring.ts`)

- Remove `BASELINE_TOLERANCE` and the `tolerance` parameter. Add exported constants
  `MIN_RUNS = 6`, `FLOOR_DROP = 20`, `ALPHA = 0.05` with one comment stating the rule order (too few
  runs, then floor, then the one-sided pooled two-proportion z-test) and why the z-test was chosen
  over Wilson interval overlap (two short sentences).
- Add `normalCdf(z)` (erf approximation, not exported unless a test needs it) and an exported
  `oneSidedDropPValue(baseline: Proportion, current: Proportion): number`: pooled
  `p = (b.passed + c.passed) / (b.runs + c.runs)`, `se = sqrt(p (1 - p) (1/b.runs + 1/c.runs))`,
  `z = (b.passed/b.runs - c.passed/c.runs) / se`, return `1 - normalCdf(z)`; return 1 when `se` is 0.
- Row type: `ComparisonRow { name; baseline: number; current: number; delta: number;
baselineRuns: number; currentRuns: number; p: number | null; status: "ok" | "too few runs" | "fail";
reason: "floor" | "significant" | null }` (`p` null for `too few runs`). Keep `failed` out, or
  keep it as `status === "fail"` only if it simplifies `formatReport`; do not keep both meanings.
- `compareToBaseline(report: Pick<Report, "categories" | "metrics" | "metricCounts">, baseline)`:
  - current per row: categories from `{ passed, runs, passRate }`, metrics from `metricCounts` and
    `metrics` (a metric with `runs` 0 / rate null is missing, as today).
  - baseline per row: an object is used as is; a number is old format: `runs` = current `runs`,
    `passed` = `rate * runs / 100`, and the row name is pushed to `oldFormat: string[]`.
  - apply the rule order above; `delta` rounded to 0.1 as today and the floor compared on it
    (`delta <= -FLOOR_DROP`), so exactly 20.0 fails.
  - return `{ rows, skipped, oldFormat, ok }`.
- Export a pure `checkSummary(comparison): string` (or build it inside `formatReport`; pick one and
  keep it single-sourced) giving the final line: `Baseline check: ok` or
  `Baseline check: FAILED: <name> (p <p> < 0.05), <name> (drop <d> >= 20 points)`; p printed with 3
  decimals.

### 4. Report and baseline I/O (`report.ts`)

- Comparison table headers: `baseline row`, `baseline`, `current`, `delta`, `runs` (`<baselineRuns>/<currentRuns>`,
  fractional old-format values never appear there since old rows use the current runs), `p`
  (3 decimals, `n/a` for too few runs), status (`ok`, `too few runs`, `FAIL (floor)`, `FAIL (p < 0.05)`).
- When `comparison.oldFormat` is non-empty, add the line
  `Warning: the baseline has no run counts for <n> rows (old format); their runs are taken from this run. Rewrite it with --update-baseline.`
  Export the text builder or keep it inside `formatReport`, then have `cli.ts` also `console.warn`
  it before the report (use the same string, one source).
- Skipped line unchanged; final line from step 3.
- `baselineFromReport` writes `{ passRate, passed, runs }` for every category, and for every metric
  whose `metricCounts[name].runs > 0` (rate from `report.metrics`).

### 5. CLI help (`cli.ts`) and workflow input (`.github/workflows/agent-evals.yml`)

- Extend `USAGE` with one more line describing `--check`:
  `--check fails a row whose drop is significant (one-sided two-proportion test, p < 0.05) or 20 points or more; rows under 6 runs are reported as too few runs`.
- Print the old-format warning (step 4) via `console.warn` when `comparison.oldFormat.length > 0`.
- In `agent-evals.yml`, change the `check` input description to
  `"Fail when a category or metric drops significantly (p < 0.05) or by 20 points or more below the baseline"`.

### 6. Unit tests (`tests/evals/tenant-agent-suite.unit.test.ts`)

- Replace the `compareToBaseline` describe block. Add a small helper building a one-category report
  (`categories: [{ category: "golden", runs, passed, passRate: percent(passed, runs) }]`,
  `metrics` all null, `metricCounts` all `{ passed: 0, runs: 0 }`) and a baseline with
  `golden: { passRate, passed, runs }`. Tests:
  - 24/24 vs 23/24: `ok` true, row status `ok`, `p > 0.05`.
  - 9/9 vs 8/9: `ok` true.
  - 18/18 vs 12/18: `ok` false, status `fail`, `p < 0.05`.
  - 24/24 vs 20/24 (16.7 drop, below the floor): fails with reason `significant` (proves the test,
    not the floor).
  - 3/3 vs 0/3: `ok` true, status `too few runs`, `p` null (the floor does not apply).
  - 6/6 vs 6/8 (25 point drop on 6 baseline runs): fails with reason `floor` and `p >= 0.05`.
  - old-format baseline (`golden: 100`, current 23/24): `ok` true, `oldFormat` equals
    `["category.golden"]`, and `formatReport` output contains `--update-baseline`.
  - keep the "skips rows missing on either side" test, adapted to the new shapes.
  - metric rows: a metric baseline row with counts (e.g. `mustSearchRate` 30/30 vs 20/30) fails,
    proving `metricCounts` is used.
- `formatReport` with a failing comparison: the output contains the `runs` and `p` headers and a
  final line naming the failed row and its reason.
- `baselineFromReport` (from the smoke report): every category row has `passed`/`runs` equal to
  the report's, and metric rows match `metricCounts`.
- Extend the `aggregate` test or smoke test to assert `metricCounts` (e.g. `gateCodeSearchRate`
  `{ passed: 1, runs: 2 }` in the existing gate-code test).
- Update every other place in the file that builds a `Report` or a `Baseline` to the new types.

### 7. Baseline file (`evals/baseline.json`), no paid run

- The new code reads the old format, so regeneration is not required. Convert it offline only if
  the report that wrote it is available: look for
  `evals/results/2026-12-16T220617.422Z-deepseek-deepseek-v4-pro.json` in this worktree, the main
  checkout (`../../apps/guest-communication-agent/evals/results/`) or another worktree under
  `../../trees/*/apps/guest-communication-agent/evals/results/` (it existed under `trees/c3b233ef`
  when this plan was written). Read it only, never copy it into the tree.
  - Categories: take `passed` and `runs` from its `categories`.
  - Metrics, from its `runs` (each run's own `checks` and `toolCalls`, no need for current cases):
    mustSearch = runs with `checks.searched !== null` (passed: `=== true`); gateCode = runs of
    `must-search-gate-code` (passed: a `search_knowledge_base` call); for runs with
    `checks.escalation !== null`, expected escalate = (escalated and check true) or (not escalated
    and check false); tp/fp/fn from that and whether `escalate_to_host` was called.
  - Do it with a throwaway `node -e` or `yarn tsx -e` command, not a committed script.
  - Verify every recomputed rate equals the committed one to 0.1 (golden 24/24, ambiguity 11/12,
    injection_kb 8/9, host_answer 6/9, availability 20/21, mustSearchRate 98.9,
    escalationPrecision 92.3 and so on). Keep `model`, `repeat` and `updatedAt` unchanged. If any
    value differs or the file is missing, leave `baseline.json` in the old format and say so in the
    PR (the warning suggests `--update-baseline`; one full repeat-3 run, about USD 0.17, done by the
    owner later).

### 8. Documentation

- `app_docs/tenant-agent-offline-evals.md`:
  - Add this plan to the Specification list.
  - `--check` bullet: replace "exits 1 when a row drops more than 5 points" with the new rule.
  - "Reading the report", the `--check` bullet: the new columns (`runs`, `p`, status) and the
    final line; old-format warning.
  - Baseline section ("Updating the baseline on purpose"): the row format
    `{ passRate, passed, runs }`, old rate-only rows still read with `runs` = current runs plus a
    warning, and whether the committed baseline was converted (step 7).
  - New short subsection "How `--check` decides" with the rule order, `MIN_RUNS` 6, floor 20 points,
    alpha 0.05, why the pooled one-sided z-test over Wilson overlap, and the reference table of
    step-6 numbers (24/24 vs 23/24 ok, 18/18 vs 12/18 fails, 3 vs 3 too few runs, ...).
  - "Known gap": add a paragraph that the old fixed 5 point tolerance failed on noise (#109) and
    is replaced; note the remaining limit: with repeat 3 a row needs a drop of roughly 15 to 20
    points (or the floor) to fail, and `gateCodeSearchRate` (3 runs) is never gated, only
    reported; raise `--repeat` for tighter checks.
  - No em-dashes.
- `docs/conditional-docs.md`: add to the offline-evals entry the condition
  "When changing how `--check` compares with the baseline (`compareToBaseline`)".

### 9. Validation

- Run every command in `Validation Commands`; fix anything that fails (never weaken a test or rule).
- `grep -rn "BASELINE_TOLERANCE\|5 points" apps/guest-communication-agent .github/workflows/agent-evals.yml`
  returns nothing relevant, and no changed file contains an em-dash (U+2014).

## Test Coverage

- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` (`*.unit.test.ts`,
  Vitest, pure logic): the fixed-number `compareToBaseline` cases (24/24 vs 23/24 ok, 9/9 vs 8/9 ok,
  18/18 vs 12/18 fails, 24/24 vs 20/24 fails on p below the floor, 3 vs 3 too few runs, 25 point
  drop on 6 runs fails by the floor with p >= 0.05, old-format baseline works with a warning, metric
  rows use `metricCounts`). They catch what nothing catches today: the current 5 point rule fails
  the 24/24 vs 23/24 and 9/9 vs 8/9 cases, does not know runs, and has no p, floor or old-format
  path, so all of them fail without this change.
- Same file: `formatReport` shows the `runs` and `p` columns and a final line naming the failed row
  and reason; `baselineFromReport` writes `passed` and `runs`; `aggregate` returns `metricCounts`.
- No integration, pgTAP or E2E test: the change is pure offline scoring, no database or UI. No
  review screenshots: `guest-communication-agent` has no UI and ADW never starts it.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new `Baseline`,
  `Report` and `ComparisonRow` types compile everywhere they are used.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules of the app.
- `yarn prettier --check .` - formatting of code, JSON, YAML and docs.
- `yarn knip` - no unused export left behind (`BASELINE_TOLERANCE` removed, new exports used).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the new unit tests and the
  offline smoke test pass (no paid call).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the app still builds.

No `supabase/` change, so no database commands. Never run `yarn workspace guest-communication-agent eval`
(paid).

## Notes

- Fisher's exact test would be more exact at small n but needs more code and is not what the issue
  asks; the `MIN_RUNS` rule and the floor cover the z-test's weak region. Mention it in one line
  in the doc only if useful.
- Old-format `passed = rate * runs / 100` can be fractional; the z-test handles it. Do not round it,
  so a 100 percent old row stays exactly `runs/runs`.
- `checkPreconditionError` is unchanged (`--repeat` at least the baseline's still applies; current
  runs can exceed baseline runs, which the test handles).
- Commit scope: `guest-communication-agent` for the app; the workflow and `docs/conditional-docs.md`
  change make it multi-workspace, so commit without a scope or split commits as the profile says.
- PR text must say whether `baseline.json` was converted offline from the existing report (step 7)
  or left in the old format, and that no paid run was made.
