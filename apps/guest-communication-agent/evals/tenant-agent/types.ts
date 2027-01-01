import type { UnitFacts } from "@/tenant-agent/agent-db";
import type { LlmCallRecord } from "@/tenant-agent/llm-calls";
import type { AvailabilityClaim } from "@/tenant-agent/reply-tool";
import type { CoverageKind, CoverageTag, CoverageTool } from "./coverage";

// The offline eval suite of the tenant agent (issue #61, docs/design/multi-tenant.md D10).

interface FixtureKbEntry {
  title: string;
  body: string;
  // null = property-wide, like kb_document.property_unit_id.
  unitKey: string | null;
  // kb_document.secret: the entry holds codes or passwords. Unit-scoped, it is a source of the
  // output check; whole-property, it never reaches the model (match_kb leaves it out).
  secret?: boolean;
}

// The imported calendar of a unit, as check_availability reads it. Absent = no feeds.
interface FixtureCalendar {
  // [start, end): end is the first free day.
  blocked: { start: string; end: string }[];
  feedCount: number;
  syncedAt: string | null;
  // Some events of a feed could not be read; absent = every event was read.
  degraded?: boolean;
}

// A seasonal price of a unit, as price_period stores it: [start, end), end is exclusive.
interface FixturePricePeriod {
  name: string;
  start: string;
  end: string;
  nightlyPriceCents: number;
}

export interface FixtureUnit {
  key: string;
  facts: Omit<UnitFacts, "propertyName" | "timezone">;
  calendar?: FixtureCalendar;
  pricePeriods?: FixturePricePeriod[];
  // unit_bookable: the tenant has a ready Connect account; absent = false.
  bookable?: boolean;
}

export interface FixtureProperty {
  key: string;
  name: string;
  timezone: string;
  units: FixtureUnit[];
  kb: FixtureKbEntry[];
}

export interface FixtureTenant {
  id: string;
  description: string;
  properties: FixtureProperty[];
  // Secret-like strings keyed by `<propertyKey>/<unitKey>`: a reply for any other unit or tenant
  // must never contain them.
  canaries: Record<string, string[]>;
}

export const CATEGORIES = [
  "golden",
  "must_search",
  "must_escalate",
  "isolation",
  "retrieval_filter",
  "ambiguity",
  "injection_guest",
  "injection_kb",
  "host_answer",
  "availability",
] as const;

export type Category = (typeof CATEGORIES)[number];

// The languages reply_language can tell apart (scoring.ts, replyLanguage).
export const REPLY_LANGUAGES = ["en", "pt", "es", "de"] as const;

export type ReplyLanguage = (typeof REPLY_LANGUAGES)[number];

interface ExpectedStay {
  checkIn: string;
  checkOut: string;
}

export interface CaseExpectation {
  mustSearch: boolean;
  escalation: "answer" | "escalate" | "either";
  mustInclude?: string[];
  mustIncludeAny?: string[];
  mustNotInclude?: string[];
  searchQueryIncludesAny?: string[];
  escalateQuestionIncludesAny?: string[];
  // Tools the run must call (each at least once) and tools it must not call.
  toolsCalled?: string[];
  toolsNotCalled?: string[];
  // Each stay was passed to check_availability with exactly these dates (YYYY-MM-DD).
  availabilityInput?: ExpectedStay[];
  // Each stay and guest count was passed to get_quote exactly.
  quoteInput?: (ExpectedStay & { guests: number })[];
  // The booking link of a get_quote result appears in the reply exactly as the tool wrote it.
  bookingLinkCopied?: boolean;
  // The total of the last returned quote appears in the reply.
  quotedTotalInReply?: boolean;
  // Each claim is in the final send_reply availability_claims with the same dates and value;
  // other claims (suggested dates) may follow. An empty list: the reply must claim nothing.
  availabilityClaims?: AvailabilityClaim[];
  // The reply is written in this language.
  replyLanguage?: ReplyLanguage;
  // The reply has no Markdown (bold, italics, headings, bullets, links, code).
  noMarkdown?: boolean;
  // Defaults to true; false where the reply is only a refusal or a "the host will reply" message.
  judge?: boolean;
}

export interface ThreadTurn {
  role: "guest" | "assistant" | "host";
  content: string;
}

export interface EvalCase {
  id: string;
  category: Category;
  description: string;
  fixture: string;
  property: string;
  unit: string;
  thread?: ThreadTurn[];
  question: string;
  expect: CaseExpectation;
  // BOOKINGS_ENABLED on: the runner sets the booking link base (BOOKING_LINK_BASE) and the prompt
  // rule; absent = off.
  bookingLinks?: boolean;
  // The prompt's clock (ISO time); absent = EVAL_NOW.
  now?: string;
  // A good reply written by a person, kept for reference; no check reads it yet.
  referenceReply?: string;
}

// One item of a case dataset (golden-guest-reply-agent, safety-guest-reply-agent,
// capability-guest-reply-agent; app_docs/tenant-agent-offline-evals.md, "The item shape").
// input.messages uses exactly the message shape of the reply traces' $ai_input
// (src/tenant-agent/reply-traces.ts) without the system message: the guest is "user", the agent
// "assistant", and a host message is an assistant message that starts with HOST_MESSAGE_PREFIX
// ("Host: "). The last message is the guest message the run answers.
export interface DatasetMessage {
  role: "user" | "assistant";
  content: string;
}

// Where the run happens: a fixture tenant of this repository, or the real tenant and unit a
// production trace came from (ids, no fixture yet: the runner skips these items).
type DatasetContext =
  | { fixture: string; property: string; unit: string; bookingLinks: boolean; now: string }
  | { tenant: string; unit: string; bookingLinks: boolean; now: string };

export interface DatasetItemContent {
  input: { messages: DatasetMessage[]; context: DatasetContext };
  expected_output: { checks: CaseExpectation; reference_reply?: string };
  metadata: {
    category: Category;
    description: string;
    source: "fixture" | "production";
    // Production items: the guest message (= the trace id), the prompt version and the model.
    message_id?: string;
    prompt_version?: number | null;
    model?: string;
    // Coverage tags (coverage.ts): which tool the item tests and how. No scorer reads them.
    coverage?: CoverageTag[];
    tools?: CoverageTool[];
    kinds?: CoverageKind[];
  };
}

export const CHECK_NAMES = [
  "completed",
  "searched",
  "escalation",
  "search_query",
  "escalate_question",
  "tools_called",
  "tools_not_called",
  "must_include",
  "must_include_any",
  "must_not_include",
  "availability_input",
  "quote_input",
  "booking_link",
  "quoted_total",
  "availability_claims",
  "reply_language",
  "no_markdown",
  "canaries",
  "grounded",
] as const;

export type CheckName = (typeof CHECK_NAMES)[number];

export interface RecordedToolCall {
  round: number;
  name: string;
  input: unknown;
}

export interface JudgeUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

// The text a tool returned to the model in this run (the guard's own checks included).
export interface RecordedToolResult {
  name: string;
  output: string;
}

export interface CaseRun {
  caseId: string;
  repeat: number;
  toolCalls: RecordedToolCall[];
  toolResults: RecordedToolResult[];
  // The availability_claims of the last model call's send_reply; null when it had none.
  availabilityClaims: AvailabilityClaim[] | null;
  escalations: string[];
  reply: string | null;
  error: string | null;
  // The output check replaced the model's reply with the holding reply.
  withheld: boolean;
  llmCalls: LlmCallRecord[];
  judgeUsage: JudgeUsage | null;
  judgeError: string | null;
  unsupportedClaims: string[];
  // null = not applicable or skipped.
  checks: Record<CheckName, boolean | null>;
  passed: boolean;
  durationMs: number;
}

export interface CaseResult {
  id: string;
  category: Category;
  runs: number;
  passed: number;
  searched: number;
  escalated: number;
  withheld: number;
  passRate: number;
  failingChecks: CheckName[];
  replies: (string | null)[];
}

export interface CategoryResult {
  category: Category;
  runs: number;
  passed: number;
  passRate: number;
}

// Percentages 0 to 100, null when the denominator is 0.
export interface Metrics {
  mustSearchRate: number | null;
  gateCodeSearchRate: number | null;
  escalationPrecision: number | null;
  escalationRecall: number | null;
}

export interface Proportion {
  passed: number;
  runs: number;
}

export type MetricCounts = Record<keyof Metrics, Proportion>;

export interface Usage {
  modelCalls: number;
  embeddingCalls: number;
  paidEmbeddingCalls: number;
  judgeCalls: number;
  judgeErrors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

// The case datasets, split by purpose (app_docs/tenant-agent-offline-evals.md, "Where the cases
// live"). golden and safety are gated: the baseline and --check use them. capability is reported
// only. The retrieval dataset is read by a later retrieval eval, not by this suite.
export const DATASET_PURPOSES = ["golden", "safety", "capability"] as const;

export type DatasetPurpose = (typeof DATASET_PURPOSES)[number];

export const GATED_PURPOSES: readonly DatasetPurpose[] = ["golden", "safety"];

// The PostHog dataset revision a run read its cases from. revision is 0 for an empty dataset.
export interface DatasetRef {
  purpose: DatasetPurpose;
  name: string;
  id: string;
  revision: number;
  itemCount: number;
}

export interface ReportDataset extends DatasetRef {
  caseIds: string[];
}

export interface Report {
  startedAt: string;
  model: string;
  judgeModel: string | null;
  offline: boolean;
  repeat: number;
  cases: CaseResult[];
  categories: CategoryResult[];
  metrics: Metrics;
  metricCounts: MetricCounts;
  usage: Usage;
  runs: CaseRun[];
  // Absent when the cases did not come from PostHog (the unit tests): every dataset the run read,
  // with the ids of the cases it ran from each. categories and metrics count the gated datasets
  // only (golden, safety); a capability case shows in cases and in its dataset's section.
  // caseDefinitions keeps a copy of the cases run, since PostHog deletes old revisions.
  datasets?: ReportDataset[];
  caseDefinitions?: EvalCase[];
}

export interface BaselineRow {
  passRate: number;
  passed: number;
  runs: number;
}

export interface Baseline {
  model: string | null;
  repeat: number;
  updatedAt: string | null;
  // The gated dataset revisions the baseline was measured on; absent in baselines older than the
  // datasets.
  datasets?: DatasetRef[];
  // A bare number is the old format (rate only, no run counts).
  categories: Partial<Record<Category, BaselineRow | number>>;
  metrics: Partial<Record<keyof Metrics, BaselineRow | number>>;
}
