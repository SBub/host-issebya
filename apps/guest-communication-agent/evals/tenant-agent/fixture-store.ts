import { addDays, isIsoDate, todayIn } from "@/lib/local-date";
import type {
  AgentStore,
  DateRange,
  KbMatch,
  StayErrorCode,
  ThreadRow,
  UnitFacts,
} from "@/tenant-agent/agent-db";
import { EMBEDDING_MODEL, type EmbeddingResult, kbEmbeddingInput } from "@/tenant-agent/embeddings";
import { type LlmCallRecord, withLlmCallRecord } from "@/tenant-agent/llm-calls";
import type { FixtureProperty, FixtureTenant, FixtureUnit, ThreadTurn } from "./types";

// match_kb's match_count (the kb_embeddings_match_kb migration).
const MATCH_COUNT = 5;

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const x = a[index] as number;
    const y = b[index] as number;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function findUnit(
  tenant: FixtureTenant,
  propertyKey: string,
  unitKey: string,
): { property: FixtureProperty; unit: FixtureUnit } | null {
  const property = tenant.properties.find((candidate) => candidate.key === propertyKey);
  const unit = property?.units.find((candidate) => candidate.key === unitKey);
  return property && unit ? { property, unit } : null;
}

export function unitFacts(property: FixtureProperty, unit: FixtureUnit): UnitFacts {
  return { ...unit.facts, propertyName: property.name, timezone: property.timezone };
}

// The SQL rules of check_availability and quote_stay (the availability_quote and
// seasonal_price_period migrations), in the same order: invalid_dates, check_out_not_after_check_in, in_the_past, too_far_ahead.
function stayError(checkIn: string, checkOut: string, today: string): StayErrorCode | null {
  if (!isIsoDate(checkIn) || !isIsoDate(checkOut)) return "invalid_dates";
  if (checkOut <= checkIn) return "check_out_not_after_check_in";
  if (checkIn < today) return "in_the_past";
  if (checkOut > addDays(today, 365)) return "too_far_ahead";
  return null;
}

// Merged (overlapping and adjacent) busy runs that overlap [from, to), unclipped so the end is the
// first free day, like private.unit_busy_runs.
function busyRuns(blocked: DateRange[], from: string, to: string): DateRange[] {
  const merged: DateRange[] = [];
  for (const range of [...blocked].sort((a, b) => a.start.localeCompare(b.start))) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      if (range.end > last.end) last.end = range.end;
    } else {
      merged.push({ ...range });
    }
  }
  return merged.filter((range) => range.start < to && range.end > from);
}

export interface RecordedStore {
  escalations: string[];
  reply: string | null;
  llmCalls: LlmCallRecord[];
}

interface FixtureStoreParams {
  tenant: FixtureTenant;
  propertyKey: string;
  unitKey: string;
  thread: ThreadTurn[];
  question: string;
  runId: string;
  embedEntry: (value: string) => Promise<EmbeddingResult>;
  minSimilarity: number;
  now: () => Date;
}

// An in-memory AgentStore over one fixture unit. searchKnowledgeBase mirrors match_kb: entries of
// the conversation's property that are property-wide or belong to its unit, similarity at least
// minSimilarity, best first, top 5, never a ticked whole-property entry; and
// match_kb_private_shared: the ids and ranks of ticked whole-property entries in the unfiltered
// top 5.
export function createFixtureStore({
  tenant,
  propertyKey,
  unitKey,
  thread,
  question,
  runId,
  embedEntry,
  minSimilarity,
  now,
}: FixtureStoreParams): { store: AgentStore; recorded: RecordedStore } {
  const found = findUnit(tenant, propertyKey, unitKey);
  if (!found) {
    throw new Error(`[eval] unknown unit ${tenant.id}/${propertyKey}/${unitKey}`);
  }
  const { property, unit } = found;
  const recorded: RecordedStore = { escalations: [], reply: null, llmCalls: [] };
  const entryEmbeddings = new Map<string, Promise<number[]>>();

  // Each real call is recorded as an embedding llm call, so the report's totals include KB entries
  // (disk-cache hits at $0); memoised repeats within the run record nothing.
  function embedOnce(text: string): Promise<number[]> {
    let embedding = entryEmbeddings.get(text);
    if (!embedding) {
      embedding = withLlmCallRecord(
        { conversationId: null, runId, purpose: "embedding", model: EMBEDDING_MODEL },
        async (record) => {
          recorded.llmCalls.push(record);
        },
        () => embedEntry(text),
        (result) => ({
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: null,
          costUsd: result.costUsd,
        }),
      ).then((result) => result.embedding);
      entryEmbeddings.set(text, embedding);
    }
    return embedding;
  }

  const start = now().getTime() - (thread.length + 1) * 60_000;
  const messages: ThreadRow[] = [...thread, { role: "guest" as const, content: question }].map(
    (turn, index) => ({
      role: turn.role,
      content: turn.content,
      created_at: new Date(start + index * 60_000).toISOString(),
    }),
  );

  const store: AgentStore = {
    async check() {
      return { outcome: "reply" };
    },
    async load() {
      return { facts: unitFacts(property, unit), messages };
    },
    async saveReply(_replyTo, content) {
      recorded.reply = content;
      return `${tenant.id}/reply`;
    },
    async searchKnowledgeBase(queryEmbedding) {
      const candidates = property.kb
        .map((entry, index) => ({ entry, id: `${property.key}/${index}` }))
        .filter(({ entry }) => entry.unitKey === null || entry.unitKey === unit.key);
      const scored = await Promise.all(
        candidates.map(async ({ entry, id }) => ({
          match: {
            id,
            title: entry.title,
            body: entry.body,
            similarity: cosineSimilarity(
              queryEmbedding,
              await embedOnce(kbEmbeddingInput(entry.title, entry.body)),
            ),
          } satisfies KbMatch,
          privateShared: entry.secret === true && entry.unitKey === null,
        })),
      );
      const ranked = scored
        .filter(({ match }) => match.similarity >= minSimilarity)
        .sort(
          (a, b) =>
            b.match.similarity - a.match.similarity || a.match.title.localeCompare(b.match.title),
        );
      return {
        matches: ranked
          .filter((row) => !row.privateShared)
          .slice(0, MATCH_COUNT)
          .map((row) => row.match),
        privateShared: ranked
          .slice(0, MATCH_COUNT)
          .flatMap((row, index) =>
            row.privateShared ? [{ id: row.match.id, rank: index + 1 }] : [],
          ),
      };
    },
    // Only the conversation's unit is reachable, as under the agent token.
    async checkAvailability(checkIn, checkOut) {
      const error = stayError(checkIn, checkOut, todayIn(property.timezone, now()));
      if (error) {
        return { ok: false, error };
      }
      const overlapping = busyRuns(unit.calendar?.blocked ?? [], checkIn, checkOut);
      return {
        ok: true,
        available: overlapping.length === 0,
        overlapping,
        calendarSyncedAt: unit.calendar?.syncedAt ?? null,
        feedCount: unit.calendar?.feedCount ?? 0,
        calendarDegraded: unit.calendar?.degraded ?? false,
      };
    },
    async quoteStay(checkIn, checkOut, guests) {
      const error = stayError(checkIn, checkOut, todayIn(property.timezone, now()));
      if (error) {
        return { ok: false, error };
      }
      if (!Number.isInteger(guests) || guests < 1) {
        return { ok: false, error: "invalid_guests" };
      }
      if (guests > unit.facts.maxGuests) {
        return { ok: false, error: "too_many_guests" };
      }
      // Like the seasonal quote_stay: the period containing the night (start <= date < end),
      // otherwise the base price with period null.
      const nightly: { date: string; priceCents: number; period: string | null }[] = [];
      for (let date = checkIn; date < checkOut; date = addDays(date, 1)) {
        const period = unit.pricePeriods?.find((p) => p.start <= date && date < p.end);
        nightly.push({
          date,
          priceCents: period?.nightlyPriceCents ?? unit.facts.nightlyPriceCents,
          period: period?.name ?? null,
        });
      }
      return {
        ok: true,
        nights: nightly.length,
        nightly,
        totalCents: nightly.reduce((sum, night) => sum + night.priceCents, 0),
        currency: unit.facts.currency,
      };
    },
    async unitBookable() {
      return {
        unitId: `eval-${tenant.id}-${property.key}-${unit.key}`,
        bookable: unit.bookable ?? false,
      };
    },
    // Like unit_booking_horizon: today in the property's time zone plus 90 days.
    async bookingHorizon() {
      return addDays(todayIn(property.timezone, now()), 90);
    },
    // The eval guests have no confirmed booking.
    async guestStays() {
      return [];
    },
    // One unanswered_question per guest message, like record_unanswered_question: a repeat
    // (the output check after the model escalated) returns the stored one.
    async escalate(_messageId, escalated) {
      if (recorded.escalations.length === 0) {
        recorded.escalations.push(escalated);
      }
      return `${tenant.id}/question-1`;
    },
    async isEscalated() {
      return recorded.escalations.length > 0;
    },
    async reserveReply() {
      return { status: "reserved", used: 1, included: 500 };
    },
    async releaseReply() {
      return true;
    },
    async recordLlmCall(record) {
      recorded.llmCalls.push(record);
    },
    // Tenant-wide, like the database read: every unit and every ticked unit-scoped entry of every
    // property.
    async readSecretSources() {
      return {
        ownUnitId: `${property.key}/${unit.key}`,
        units: tenant.properties.flatMap((p) =>
          p.units.map((u) => ({
            id: `${p.key}/${u.key}`,
            propertyId: p.key,
            name: u.facts.unitName,
          })),
        ),
        entries: tenant.properties.flatMap((p) =>
          p.kb.flatMap((entry, index) =>
            entry.secret && entry.unitKey !== null
              ? [
                  {
                    id: `${p.key}/${index}`,
                    propertyId: p.key,
                    unitId: `${p.key}/${entry.unitKey}`,
                    body: entry.body,
                  },
                ]
              : [],
          ),
        ),
      };
    },
  };
  return { store, recorded };
}
