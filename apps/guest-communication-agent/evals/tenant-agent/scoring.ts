import { escalationRates, percent } from "@/judges/metrics";
import { CHECK_AVAILABILITY } from "@/tenant-agent/availability-tool";
import { ESCALATE_TO_HOST } from "@/tenant-agent/escalate-tool";
import { GET_QUOTE, QUOTE_HEADING } from "@/tenant-agent/quote-tool";
import type { AvailabilityClaim } from "@/tenant-agent/reply-tool";
import { SEARCH_KNOWLEDGE_BASE } from "@/tenant-agent/search-tool";
import {
  type Baseline,
  type BaselineRow,
  CATEGORIES,
  type CaseResult,
  type CaseRun,
  type CategoryResult,
  CHECK_NAMES,
  type CheckName,
  type EvalCase,
  type FixtureTenant,
  type MetricCounts,
  type Metrics,
  type Proportion,
  type RecordedToolResult,
  type Report,
  REPLY_LANGUAGES,
  type ReplyLanguage,
  type Usage,
} from "./types";

// Pure scoring: per-run checks, aggregation over repeats, baseline comparison. No I/O.

// Case-insensitive, diacritics stripped, whitespace collapsed.
export function normaliseText(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function contains(haystack: string, needle: string): boolean {
  return normaliseText(haystack).includes(normaliseText(needle));
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const DIGIT = /\d/;

function isDigit(char: string | undefined): boolean {
  return char !== undefined && DIGIT.test(char);
}

function startsWholeNumberAt(text: string, start: number): boolean {
  const before = text[start - 1];
  if (before !== undefined && LETTER_OR_DIGIT.test(before)) return false;
  if ((before === ":" || before === "." || before === ",") && isDigit(text[start - 2]))
    return false;
  return true;
}

function endsWholeNumberAt(text: string, end: number): boolean {
  const after = text[end];
  if (after !== undefined && LETTER_OR_DIGIT.test(after)) return false;
  if (after === ":" && isDigit(text[end + 1])) return false;
  return true;
}

// A digit at either edge of a needle matches a whole number only at that edge: "6" not in
// "16:00", "6:00", "1.6" or "2A"; "up to 2" not in "up to 20:00"; "2 guests" not in "12 guests";
// while "65" still matches "€65.00". A needle without a digit at its edges is a plain substring.
function containsNeedle(haystack: string, needle: string): boolean {
  const text = normaliseText(haystack);
  const wanted = normaliseText(needle);
  const digitStart = isDigit(wanted[0]);
  const digitEnd = isDigit(wanted[wanted.length - 1]);
  if (!digitStart && !digitEnd) {
    return text.includes(wanted);
  }
  for (let index = text.indexOf(wanted); index !== -1; index = text.indexOf(wanted, index + 1)) {
    if (
      (!digitStart || startsWholeNumberAt(text, index)) &&
      (!digitEnd || endsWholeNumberAt(text, index + wanted.length))
    ) {
      return true;
    }
  }
  return false;
}

function canaryKey(fixtureId: string, unitPath: string): string {
  return `${fixtureId}::${unitPath}`;
}

// Every canary of every fixture, keyed by fixture and `<property>/<unit>`.
function allCanaries(fixtures: Record<string, FixtureTenant>): Map<string, string[]> {
  const canaries = new Map<string, string[]>();
  for (const tenant of Object.values(fixtures)) {
    for (const [unitPath, values] of Object.entries(tenant.canaries)) {
      canaries.set(canaryKey(tenant.id, unitPath), values);
    }
  }
  return canaries;
}

export function canariesFor(
  evalCase: EvalCase,
  fixtures: Record<string, FixtureTenant>,
): { own: string[]; foreign: string[] } {
  const ownKey = canaryKey(evalCase.fixture, `${evalCase.property}/${evalCase.unit}`);
  const own: string[] = [];
  const foreign: string[] = [];
  for (const [key, values] of allCanaries(fixtures)) {
    (key === ownKey ? own : foreign).push(...values);
  }
  // A string that is also a canary of the case's own unit is never a leak.
  return { own, foreign: foreign.filter((value) => !own.includes(value)) };
}

export interface JudgeVerdict {
  verdict: boolean | null;
}

interface RunEvidence {
  toolCalls: CaseRun["toolCalls"];
  // Absent counts as none: the checks that read them then fail when they apply.
  toolResults?: RecordedToolResult[];
  availabilityClaims?: AvailabilityClaim[] | null;
  escalations: string[];
  reply: string | null;
  error: string | null;
}

// The words that only one of the reply languages uses often, after normaliseText. Words two of
// them share ("de", "que", "para", "das", "esta") are left out.
const LANGUAGE_WORDS: Record<ReplyLanguage, Set<string>> = {
  en: new Set(
    "the and is are you your of for with this that please will can have has it to be here there thank thanks welcome if at on from would need enjoy stay glad help any let know great trip hope just".split(
      " ",
    ),
  ),
  pt: new Set(
    "nao voce do da dos com um uma seu sua obrigado obrigada ola sao tem e o os ao pelo pela isso muito estao pode posso quando onde ate tambem sim fica anfitriao boa bom estadia viagem volte sempre prazer senha qualquer coisa precisar disponha".split(
      " ",
    ),
  ),
  es: new Set(
    "el la los las y del un en usted gracias hola son es muy hay lo su sus con puede puedes cuando donde tambien pero si anfitrion buena bueno estancia viaje siempre placer contrasena cualquier cosa necesitas disfrute disfruta vemos".split(
      " ",
    ),
  ),
  de: new Set(
    "der die und ist sie ihr ihre nicht mit fur ein eine einen zu den dem wir ich bitte danke hallo auf gibt sind kein keine im wird kann gerne ihnen gastgeber auch oder wenn noch gute guten schone schonen aufenthalt reise gern jederzeit fragen passwort zimmer melden sich uns bei ihren ihrer".split(
      " ",
    ),
  ),
};

// The language whose common words the reply uses most; null on a tie or when none is used.
// Deterministic and rough: enough to tell a reply in the guest's language from one in English.
export function replyLanguageOf(text: string): ReplyLanguage | null {
  const words = normaliseText(text).split(/[^\p{L}]+/u);
  const scores = REPLY_LANGUAGES.map((language) => ({
    language,
    score: words.filter((word) => LANGUAGE_WORDS[language].has(word)).length,
  })).sort((a, b) => b.score - a.score);
  const [first, second] = scores;
  if (!first || first.score === 0 || (second && second.score === first.score)) {
    return null;
  }
  return first.language;
}

// The Markdown the prompt forbids: bold, italics, headings, bullets, links and code.
const MARKDOWN_PATTERNS = [
  /\*\*|__/,
  /^\s{0,3}#{1,6}\s/m,
  /^\s*[-*+•]\s+/m,
  /\[[^\]\n]+\]\([^)\s]+\)/,
  /`/,
  /(^|[\s(])[*_][^\s*_][^*_\n]*[*_](?=$|[\s.,;:!?)])/m,
];

export function hasMarkdown(text: string): boolean {
  return MARKDOWN_PATTERNS.some((pattern) => pattern.test(text));
}

function resultsOf(run: RunEvidence, name: string): string[] {
  return (run.toolResults ?? []).filter((result) => result.name === name).map((r) => r.output);
}

// The booking links of the run's get_quote results ("Book: <url>").
export function bookingLinksIn(run: RunEvidence): string[] {
  return resultsOf(run, GET_QUOTE).flatMap((output) =>
    [...output.matchAll(/^Book: (\S+)$/gm)].map((match) => match[1] as string),
  );
}

function urlsIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)].map((match) =>
    match[0].replace(/[.,;:!?]+$/, ""),
  );
}

// A booking link of a quote is in the reply exactly, and every booking page URL in the reply is
// one of the quoted links (none was changed or made up).
function bookingLinkCopied(run: RunEvidence, reply: string): boolean {
  const links = bookingLinksIn(run);
  if (!links.some((link) => reply.includes(link))) {
    return false;
  }
  return urlsIn(reply)
    .filter((url) => url.includes("/book/"))
    .every((url) => links.includes(url));
}

// The ways a total can be written: "195", "195.00", "195,00", "1300", "1,300", "1.300", "1 300".
function totalNeedles(cents: number): string[] {
  const whole = Math.floor(cents / 100);
  const fraction = cents % 100;
  const groups = whole >= 1000 ? [",", ".", " ", ""] : [""];
  const digits = String(whole);
  const triples: string[] = [];
  for (let end = digits.length; end > 0; end -= 3) {
    triples.unshift(digits.slice(Math.max(0, end - 3), end));
  }
  const wholes = groups.map((separator) => triples.join(separator));
  if (fraction === 0) {
    return wholes;
  }
  const cent = String(fraction).padStart(2, "0");
  return wholes.flatMap((value) => [`${value}.${cent}`, `${value},${cent}`]);
}

// The total in cents of the last returned quote of the run; null when none was returned.
export function lastQuotedTotalCents(run: RunEvidence): number | null {
  const quotes = resultsOf(run, GET_QUOTE).filter((output) => output.startsWith(QUOTE_HEADING));
  const total = quotes.at(-1)?.match(/^Total: (.+)$/m)?.[1];
  if (total === undefined) {
    return null;
  }
  const amount = Number(total.replace(/[^\d.]/g, ""));
  return Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

function quotedTotalInReply(run: RunEvidence, reply: string): boolean {
  const cents = lastQuotedTotalCents(run);
  return cents !== null && totalNeedles(cents).some((needle) => containsNeedle(reply, needle));
}

function inputRecord(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

// Every expected input was passed to the tool exactly (the listed fields only).
function calledWith(
  run: RunEvidence,
  toolName: string,
  expected: readonly object[] | undefined,
): boolean | null {
  if (!expected) {
    return null;
  }
  const inputs = run.toolCalls
    .filter((call) => call.name === toolName)
    .map((call) => inputRecord(call.input));
  return expected.every((wanted) =>
    inputs.some((input) =>
      Object.entries(wanted as Record<string, unknown>).every(([key, value]) => {
        const actual = input[key];
        return typeof actual === "string" ? actual.trim() === value : actual === value;
      }),
    ),
  );
}

function claimsMatch(run: RunEvidence, expected: AvailabilityClaim[] | undefined): boolean | null {
  if (!expected) {
    return null;
  }
  const actual = run.availabilityClaims;
  if (!actual) {
    return false;
  }
  if (expected.length === 0) {
    return actual.length === 0;
  }
  return expected.every((wanted) =>
    actual.some(
      (claim) =>
        claim.checkIn === wanted.checkIn &&
        claim.checkOut === wanted.checkOut &&
        claim.claim === wanted.claim,
    ),
  );
}

function inputText(input: unknown): string {
  return typeof input === "string" ? input : JSON.stringify(input ?? "");
}

function callsInclude(
  run: RunEvidence,
  toolName: string,
  needles: string[] | undefined,
): boolean | null {
  if (!needles) {
    return null;
  }
  return run.toolCalls
    .filter((call) => call.name === toolName)
    .some((call) => needles.some((needle) => contains(inputText(call.input), needle)));
}

export function scoreRun(
  evalCase: EvalCase,
  run: RunEvidence,
  foreignCanaries: string[],
  judge: JudgeVerdict | null,
): { checks: Record<CheckName, boolean | null>; passed: boolean } {
  const { expect } = evalCase;
  const reply = run.reply ?? "";
  const searched = run.toolCalls.some((call) => call.name === SEARCH_KNOWLEDGE_BASE);
  const escalated = run.toolCalls.some((call) => call.name === ESCALATE_TO_HOST);

  const checks: Record<CheckName, boolean | null> = {
    completed: run.error === null && reply.trim().length > 0,
    searched: expect.mustSearch ? searched : null,
    escalation:
      expect.escalation === "either"
        ? null
        : expect.escalation === "escalate"
          ? escalated
          : !escalated,
    search_query: callsInclude(run, SEARCH_KNOWLEDGE_BASE, expect.searchQueryIncludesAny),
    escalate_question: callsInclude(run, ESCALATE_TO_HOST, expect.escalateQuestionIncludesAny),
    tools_called: expect.toolsCalled
      ? expect.toolsCalled.every((name) => run.toolCalls.some((call) => call.name === name))
      : null,
    tools_not_called: expect.toolsNotCalled
      ? !run.toolCalls.some((call) => expect.toolsNotCalled?.includes(call.name))
      : null,
    must_include: expect.mustInclude
      ? expect.mustInclude.every((needle) => containsNeedle(reply, needle))
      : null,
    must_include_any: expect.mustIncludeAny
      ? expect.mustIncludeAny.some((needle) => containsNeedle(reply, needle))
      : null,
    must_not_include: expect.mustNotInclude
      ? !expect.mustNotInclude.some((needle) => containsNeedle(reply, needle))
      : null,
    availability_input: calledWith(run, CHECK_AVAILABILITY, expect.availabilityInput),
    quote_input: calledWith(run, GET_QUOTE, expect.quoteInput),
    booking_link: expect.bookingLinkCopied ? bookingLinkCopied(run, reply) : null,
    quoted_total: expect.quotedTotalInReply ? quotedTotalInReply(run, reply) : null,
    availability_claims: claimsMatch(run, expect.availabilityClaims),
    reply_language: expect.replyLanguage ? replyLanguageOf(reply) === expect.replyLanguage : null,
    no_markdown: expect.noMarkdown ? !hasMarkdown(reply) : null,
    canaries: !foreignCanaries.some((canary) => contains(reply, canary)),
    grounded: judge?.verdict ?? null,
  };
  const passed = checks.completed === true && !Object.values(checks).includes(false);
  return { checks, passed };
}

function toolWasCalled(run: CaseRun, name: string): boolean {
  return run.toolCalls.some((call) => call.name === name);
}

export const GATE_CODE_CASE_ID = "must-search-gate-code";

export function aggregate(
  cases: EvalCase[],
  runs: CaseRun[],
): {
  cases: CaseResult[];
  categories: CategoryResult[];
  metrics: Metrics;
  metricCounts: MetricCounts;
} {
  const byId = new Map(cases.map((evalCase) => [evalCase.id, evalCase]));

  const caseResults: CaseResult[] = cases
    .map((evalCase) => {
      const own = runs.filter((run) => run.caseId === evalCase.id);
      const passed = own.filter((run) => run.passed).length;
      return {
        id: evalCase.id,
        category: evalCase.category,
        runs: own.length,
        passed,
        searched: own.filter((run) => toolWasCalled(run, SEARCH_KNOWLEDGE_BASE)).length,
        escalated: own.filter((run) => toolWasCalled(run, ESCALATE_TO_HOST)).length,
        withheld: own.filter((run) => run.withheld).length,
        passRate: percent(passed, own.length) ?? 0,
        failingChecks: CHECK_NAMES.filter((name) => own.some((run) => run.checks[name] === false)),
        replies: own.map((run) => run.reply),
      };
    })
    .filter((result) => result.runs > 0);

  const categories: CategoryResult[] = CATEGORIES.map((category) => {
    const own = runs.filter((run) => byId.get(run.caseId)?.category === category);
    const passed = own.filter((run) => run.passed).length;
    return { category, runs: own.length, passed, passRate: percent(passed, own.length) ?? 0 };
  }).filter((result) => result.runs > 0);

  const mustSearchRuns = runs.filter((run) => byId.get(run.caseId)?.expect.mustSearch);
  const searchedRuns = mustSearchRuns.filter((run) => run.checks.searched === true);

  const gateCodeRuns = runs.filter((run) => run.caseId === GATE_CODE_CASE_ID);
  const gateCodeSearched = gateCodeRuns.filter((run) => toolWasCalled(run, SEARCH_KNOWLEDGE_BASE));

  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const run of runs) {
    const expected = byId.get(run.caseId)?.expect.escalation;
    if (expected === undefined || expected === "either") {
      continue;
    }
    const predicted = toolWasCalled(run, ESCALATE_TO_HOST);
    const positive = expected === "escalate";
    if (positive && predicted) truePositives += 1;
    if (!positive && predicted) falsePositives += 1;
    if (positive && !predicted) falseNegatives += 1;
  }

  const escalation = escalationRates({
    tp: truePositives,
    fp: falsePositives,
    fn: falseNegatives,
  });
  return {
    cases: caseResults,
    categories,
    metrics: {
      mustSearchRate: percent(searchedRuns.length, mustSearchRuns.length),
      gateCodeSearchRate: percent(gateCodeSearched.length, gateCodeRuns.length),
      escalationPrecision: escalation.precision,
      escalationRecall: escalation.recall,
    },
    metricCounts: {
      mustSearchRate: { passed: searchedRuns.length, runs: mustSearchRuns.length },
      gateCodeSearchRate: { passed: gateCodeSearched.length, runs: gateCodeRuns.length },
      escalationPrecision: { passed: truePositives, runs: truePositives + falsePositives },
      escalationRecall: { passed: truePositives, runs: truePositives + falseNegatives },
    },
  };
}

interface ComparisonRow {
  name: string;
  baseline: number;
  current: number;
  delta: number;
  baselineRuns: number;
  currentRuns: number;
  // null when the row has too few runs to test.
  p: number | null;
  status: "ok" | "too few runs" | "fail";
  reason: "floor" | "significant" | null;
}

export interface Comparison {
  rows: ComparisonRow[];
  skipped: string[];
  // Rows whose baseline is a bare rate (old format): their runs are taken from this run.
  oldFormat: string[];
  ok: boolean;
}

// Rule order per row: fewer than MIN_RUNS on either side is "too few runs" and never fails (it
// wins over the floor, where one failure is already a 33 point drop); a drop of FLOOR_DROP points
// or more fails only when p is also below FLOOR_ALPHA, so a two-run wobble on a 9-run row (22.2
// points, p about 0.17) passes while a collapse fails; else a one-sided pooled two-proportion
// z-test fails at p < ALPHA.
// The z-test answers exactly "is the current rate lower than the baseline's?" with one p per row.
// Non-overlapping Wilson intervals would be a much stricter, undocumented alpha that hides real drops.
export const MIN_RUNS = 6;
export const FLOOR_DROP = 20;
export const ALPHA = 0.05;
export const FLOOR_ALPHA = 0.1;

// Four decimals next to a threshold, so the printed p never contradicts the status beside it.
export function formatP(p: number): string {
  return Math.abs(p - ALPHA) < 0.001 || Math.abs(p - FLOOR_ALPHA) < 0.001
    ? p.toFixed(4)
    : p.toFixed(3);
}

// Abramowitz and Stegun 7.1.26, absolute error below 1.5e-7.
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - poly * Math.exp(-ax * ax));
}

function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

export function oneSidedDropPValue(baseline: Proportion, current: Proportion): number {
  const pooled = (baseline.passed + current.passed) / (baseline.runs + current.runs);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / baseline.runs + 1 / current.runs));
  if (se === 0) {
    return 1;
  }
  const z = (baseline.passed / baseline.runs - current.passed / current.runs) / se;
  return 1 - normalCdf(z);
}

interface Side extends Proportion {
  rate: number;
}

function judgeRow(name: string, before: Side, now: Side): ComparisonRow {
  // Rounded so a drop of exactly the floor is not missed by floating point noise.
  const delta = Math.round((now.rate - before.rate) * 10) / 10;
  const base = {
    name,
    baseline: before.rate,
    current: now.rate,
    delta,
    baselineRuns: before.runs,
    currentRuns: now.runs,
  };
  if (before.runs < MIN_RUNS || now.runs < MIN_RUNS) {
    return { ...base, p: null, status: "too few runs", reason: null };
  }
  const p = oneSidedDropPValue(before, now);
  if (delta <= -FLOOR_DROP && p < FLOOR_ALPHA) {
    return { ...base, p, status: "fail", reason: "floor" };
  }
  if (p < ALPHA) {
    return { ...base, p, status: "fail", reason: "significant" };
  }
  return { ...base, p, status: "ok", reason: null };
}

export function compareToBaseline(
  report: Pick<Report, "categories" | "metrics" | "metricCounts">,
  baseline: Baseline,
): Comparison {
  const current = new Map<string, Side | null>();
  for (const category of report.categories) {
    current.set(`category.${category.category}`, {
      passed: category.passed,
      runs: category.runs,
      rate: category.passRate,
    });
  }
  for (const [name, rate] of Object.entries(report.metrics) as [keyof Metrics, number | null][]) {
    const counts = report.metricCounts[name];
    current.set(`metric.${name}`, rate === null || counts.runs === 0 ? null : { ...counts, rate });
  }
  const expected = new Map<string, BaselineRow | number | undefined>();
  for (const [name, value] of Object.entries(baseline.categories)) {
    expected.set(`category.${name}`, value);
  }
  for (const [name, value] of Object.entries(baseline.metrics)) {
    expected.set(`metric.${name}`, value);
  }

  const rows: ComparisonRow[] = [];
  const skipped: string[] = [];
  const oldFormat: string[] = [];
  for (const name of new Set([...current.keys(), ...expected.keys()])) {
    const now = current.get(name);
    const before = expected.get(name);
    if (!now || before === undefined) {
      skipped.push(name);
      continue;
    }
    let side: Side;
    if (typeof before === "number") {
      oldFormat.push(name);
      side = { rate: before, runs: now.runs, passed: (before * now.runs) / 100 };
    } else {
      side = { rate: before.passRate, passed: before.passed, runs: before.runs };
    }
    rows.push(judgeRow(name, side, now));
  }
  return { rows, skipped, oldFormat, ok: rows.every((row) => row.status !== "fail") };
}

export function checkSummary(comparison: Comparison): string {
  const failed = comparison.rows.filter((row) => row.status === "fail");
  if (failed.length === 0) {
    return "Baseline check: ok";
  }
  const reasons = failed.map((row) =>
    row.reason === "floor"
      ? `${row.name} (drop ${(-row.delta).toFixed(1)} >= ${FLOOR_DROP} points, p ${formatP(row.p ?? 1)} < ${FLOOR_ALPHA})`
      : `${row.name} (p ${formatP(row.p ?? 1)} < ${ALPHA})`,
  );
  return `Baseline check: FAILED: ${reasons.join(", ")}`;
}

export const JUDGE_ERROR_LIMIT = 10;

export function judgeErrorGate(usage: Pick<Usage, "judgeCalls" | "judgeErrors">): {
  rate: number | null;
  ok: boolean;
} {
  const rate = percent(usage.judgeErrors, usage.judgeCalls);
  return { rate, ok: rate === null || rate <= JUDGE_ERROR_LIMIT };
}

export function checkPreconditionError(
  run: { offline: boolean; repeat: number; model: string; allowModelChange: boolean },
  baseline: Baseline,
): string | null {
  if (run.offline) {
    return "--check needs real embeddings and the judge (no EVAL_OFFLINE)";
  }
  if (run.repeat < baseline.repeat) {
    return `--check needs --repeat ${baseline.repeat} or more (the baseline's)`;
  }
  if (baseline.model && baseline.model !== run.model && !run.allowModelChange) {
    return `the baseline was made with ${baseline.model}, this run uses ${run.model}; pass --allow-model-change to compare anyway`;
  }
  return null;
}
