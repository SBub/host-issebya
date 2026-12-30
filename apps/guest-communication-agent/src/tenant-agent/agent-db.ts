import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { isIsoDate } from "@/lib/local-date";
import {
  type AgentSigningKey,
  type AgentTokenIds,
  mintAgentToken,
} from "@/tenant-agent/agent-token";
import { toPgVector } from "@/tenant-agent/embeddings";
import { insertLlmCall, type LlmCallRecord } from "@/tenant-agent/llm-calls";
import type { StayDates } from "@/tenant-agent/stay-dates";
import type { SecretSources } from "@/tenant-agent/unit-secrets";

// Every database call of a guest-reply run goes through this store as the agent of one
// conversation (the conversation token): anon key as apikey, the agent token as the bearer, RLS decides. Each method mints
// its own short-lived token inside the call, so a token never outlives the step that used it and a
// step retry gets a fresh one.

export function createAgentClient(token: string): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url) {
    throw new Error("Missing environment variable: SUPABASE_URL");
  }
  if (!anonKey) {
    throw new Error("Missing environment variable: SUPABASE_ANON_KEY");
  }
  return createClient(url, anonKey, {
    accessToken: async () => token,
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// sent_to_host: sent while the tenant was on Free, so the host answers it, also after an upgrade.
export type SkipReason =
  "chat_off" | "newer_message" | "already_answered" | "not_found" | "sent_to_host";

export type CheckResult = { outcome: "reply" } | { outcome: "skip"; reason: SkipReason };

export interface UnitFacts {
  unitName: string;
  unitType: string;
  description: string | null;
  maxGuests: number;
  nightlyPriceCents: number;
  currency: string;
  checkInTime: string | null;
  checkOutTime: string | null;
  amenities: string[];
  houseRules: string | null;
  propertyName: string;
  timezone: string;
  // The conversation's unit, for the LLM traces only (never in the prompt). Optional: facts built
  // elsewhere (the offline suite) and step results stored before it existed have none.
  unitId?: string;
}

export interface ThreadRow {
  role: "guest" | "assistant" | "host";
  content: string;
  created_at: string;
}

export interface ReplyContext {
  facts: UnitFacts;
  messages: ThreadRow[];
}

// Stored as message_turn.turn_messages (see save_assistant_reply in supabase/migrations).
export interface ReplyTurn {
  messages: unknown[];
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  started_at: string | null;
  finished_at: string | null;
  fallback: boolean;
}

export interface KbMatch {
  id: string;
  title: string;
  body: string;
  similarity: number;
}

// A ticked whole-property entry that ranked inside the top results: id and rank only, never its
// title or body (match_kb_private_shared).
interface PrivateSharedMatch {
  id: string;
  rank: number;
}

export interface KbSearchResult {
  matches: KbMatch[];
  privateShared: PrivateSharedMatch[];
}

function parsePrivateShared(data: unknown): PrivateSharedMatch[] {
  if (!Array.isArray(data)) {
    throw new Error("[tenant-agent] match_kb_private_shared returned a bad shape");
  }
  return data.map((row: unknown) => {
    const { id, rank } = (row ?? {}) as { id?: unknown; rank?: unknown };
    if (typeof id !== "string" || typeof rank !== "number" || !Number.isInteger(rank)) {
      throw new Error("[tenant-agent] match_kb_private_shared returned a bad row");
    }
    return { id, rank };
  });
}

// One reply of the tenant's monthly allowance (see reserve_reply in supabase/migrations).
export interface ReserveResult {
  status: "reserved" | "limit_reached";
  used: number;
  included: number;
}

// The error codes of check_availability and quote_stay (see the availability_quote migration).
const STAY_ERROR_CODES = [
  "invalid_dates",
  "check_out_not_after_check_in",
  "in_the_past",
  "too_far_ahead",
] as const;
export type StayErrorCode = (typeof STAY_ERROR_CODES)[number];
const QUOTE_ERROR_CODES = [...STAY_ERROR_CODES, "invalid_guests", "too_many_guests"] as const;
export type QuoteErrorCode = (typeof QUOTE_ERROR_CODES)[number];

export interface DateRange {
  start: string;
  // Exclusive: the first free day.
  end: string;
}

export type AvailabilityResult =
  | {
      ok: true;
      available: boolean;
      overlapping: DateRange[];
      // The oldest feed success; null while a feed never succeeded or without feeds.
      calendarSyncedAt: string | null;
      feedCount: number;
      // Whether any feed applied with unreadable events, so its busy days are not confirmed.
      calendarDegraded: boolean;
    }
  | { ok: false; error: StayErrorCode };

export type QuoteResult =
  | {
      ok: true;
      nights: number;
      // period: the seasonal price that applied to the night, null for the unit's base price.
      nightly: { date: string; priceCents: number; period: string | null }[];
      totalCents: number;
      currency: string;
    }
  | { ok: false; error: QuoteErrorCode };

export interface AgentStore {
  check(messageId: string): Promise<CheckResult>;
  load(): Promise<ReplyContext>;
  saveReply(replyToMessageId: string, content: string, turn: ReplyTurn): Promise<string>;
  searchKnowledgeBase(queryEmbedding: number[]): Promise<KbSearchResult>;
  checkAvailability(checkIn: string, checkOut: string): Promise<AvailabilityResult>;
  quoteStay(checkIn: string, checkOut: string, guests: number): Promise<QuoteResult>;
  unitBookable(): Promise<{ unitId: string; bookable: boolean }>;
  bookingHorizon(): Promise<string>;
  guestStays(): Promise<StayDates[]>;
  escalate(messageId: string, question: string): Promise<string>;
  isEscalated(messageId: string): Promise<boolean>;
  reserveReply(messageId: string): Promise<ReserveResult>;
  releaseReply(messageId: string): Promise<boolean>;
  recordLlmCall(record: LlmCallRecord): Promise<void>;
  readSecretSources(): Promise<SecretSources>;
}

const THREAD_LIMIT = 20;

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const availabilityRowSchema = z.union([
  z.object({ error: z.enum(STAY_ERROR_CODES) }).strict(),
  z.object({
    available: z.boolean(),
    overlapping: z.array(z.object({ start_date: isoDay, end_date: isoDay })),
    calendar_synced_at: z.string().nullable(),
    feed_count: z.number().int().min(0),
    calendar_degraded: z.boolean(),
  }),
]);

const quoteRowSchema = z.union([
  z.object({ error: z.enum(QUOTE_ERROR_CODES) }).strict(),
  z.object({
    nights: z.number().int().min(1),
    nightly: z.array(
      z.object({
        date: isoDay,
        price_cents: z.number().int().min(0),
        period: z.string().nullable(),
      }),
    ),
    total_cents: z.number().int().min(0),
    currency: z.string(),
  }),
]);

export function failOn(error: { message: string } | null, what: string): void {
  if (error) {
    throw new Error(`[tenant-agent] ${what} failed: ${error.message}`);
  }
}

// The unit and property facts of a conversation, read under the caller's RLS (a conversation token).
async function readUnitFacts(db: SupabaseClient, conversationId: string): Promise<UnitFacts> {
  const conversation = await db
    .from("conversation")
    .select("property_id, property_unit_id")
    .eq("id", conversationId)
    .single();
  failOn(conversation.error, "reading the conversation");
  const { property_id: propertyId, property_unit_id: unitId } = conversation.data as {
    property_id: string;
    property_unit_id: string | null;
  };
  if (!unitId) {
    throw new Error("[tenant-agent] the conversation has no unit");
  }

  const [unit, property] = await Promise.all([
    db
      .from("property_unit")
      .select(
        "name, type, description, max_guests, nightly_price_cents, currency, check_in_time, check_out_time, amenities, house_rules",
      )
      .eq("id", unitId)
      .single(),
    db.from("property").select("name, timezone").eq("id", propertyId).single(),
  ]);
  failOn(unit.error, "reading the unit");
  failOn(property.error, "reading the property");

  const u = unit.data as {
    name: string;
    type: string;
    description: string | null;
    max_guests: number;
    nightly_price_cents: number;
    currency: string;
    check_in_time: string | null;
    check_out_time: string | null;
    amenities: string[] | null;
    house_rules: string | null;
  };
  const p = property.data as { name: string; timezone: string };

  return {
    unitName: u.name,
    unitType: u.type,
    description: u.description,
    maxGuests: u.max_guests,
    nightlyPriceCents: u.nightly_price_cents,
    currency: u.currency,
    checkInTime: u.check_in_time,
    checkOutTime: u.check_out_time,
    amenities: u.amenities ?? [],
    houseRules: u.house_rules,
    propertyName: p.name,
    timezone: p.timezone,
    unitId,
  };
}

export function createAgentStore(
  ids: AgentTokenIds,
  key: AgentSigningKey,
  makeClient: (token: string) => SupabaseClient = createAgentClient,
): AgentStore {
  const client = () => makeClient(mintAgentToken(ids, key));

  async function check(messageId: string): Promise<CheckResult> {
    const db = client();

    const conversation = await db
      .from("conversation")
      .select("id, property_unit_id")
      .eq("id", ids.conversationId)
      .maybeSingle();
    failOn(conversation.error, "reading the conversation");
    if (!conversation.data) {
      return { outcome: "skip", reason: "not_found" };
    }

    const target = await db
      .from("message")
      .select("id, to_host")
      .eq("id", messageId)
      .eq("role", "guest")
      .maybeSingle();
    failOn(target.error, "reading the guest message");
    if (!target.data) {
      return { outcome: "skip", reason: "not_found" };
    }
    if (target.data.to_host === true) {
      return { outcome: "skip", reason: "sent_to_host" };
    }

    const reply = await db
      .from("message")
      .select("id")
      .eq("reply_to_message_id", messageId)
      .eq("role", "assistant")
      .limit(1);
    failOn(reply.error, "reading the reply");
    if ((reply.data ?? []).length > 0) {
      return { outcome: "skip", reason: "already_answered" };
    }

    const newest = await db
      .from("message")
      .select("id")
      .eq("conversation_id", ids.conversationId)
      .eq("role", "guest")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1);
    failOn(newest.error, "reading the newest guest message");
    if (newest.data?.[0]?.id !== messageId) {
      return { outcome: "skip", reason: "newer_message" };
    }

    const unitId = conversation.data.property_unit_id as string | null;
    if (!unitId) {
      return { outcome: "skip", reason: "chat_off" };
    }
    const available = await db.rpc("unit_chat_available", { p_unit_id: unitId });
    failOn(available.error, "checking chat availability");
    if (available.data !== true) {
      return { outcome: "skip", reason: "chat_off" };
    }

    return { outcome: "reply" };
  }

  async function load(): Promise<ReplyContext> {
    const db = client();
    const [facts, thread] = await Promise.all([
      readUnitFacts(db, ids.conversationId),
      db
        .from("message")
        .select("role, content, created_at")
        .eq("conversation_id", ids.conversationId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(THREAD_LIMIT),
    ]);
    failOn(thread.error, "reading the thread");
    return { facts, messages: [...((thread.data ?? []) as ThreadRow[])].reverse() };
  }

  async function saveReply(
    replyToMessageId: string,
    content: string,
    turn: ReplyTurn,
  ): Promise<string> {
    const { data, error } = await client().rpc("save_assistant_reply", {
      reply_to_message_id: replyToMessageId,
      content,
      turn,
    });
    failOn(error, "saving the reply");
    const id = (data as { id?: string } | null)?.id;
    if (!id) {
      throw new Error("[tenant-agent] save_assistant_reply returned no row");
    }
    return id;
  }

  // The property and unit come from the conversation row under RLS, never from the model.
  async function searchKnowledgeBase(queryEmbedding: number[]): Promise<KbSearchResult> {
    const db = client();

    const conversation = await db
      .from("conversation")
      .select("property_id, property_unit_id")
      .eq("id", ids.conversationId)
      .maybeSingle();
    failOn(conversation.error, "reading the conversation");
    const scope = conversation.data as {
      property_id: string;
      property_unit_id: string | null;
    } | null;
    if (!scope?.property_unit_id) {
      return { matches: [], privateShared: [] };
    }

    const args = {
      query_embedding: toPgVector(queryEmbedding),
      property_id: scope.property_id,
      property_unit_id: scope.property_unit_id,
    };
    const [matches, privateShared] = await Promise.all([
      db.rpc("match_kb", { ...args, exclude_private_shared: true }),
      db.rpc("match_kb_private_shared", args),
    ]);
    failOn(matches.error, "searching the knowledge base");
    failOn(privateShared.error, "searching the host-only knowledge base entries");
    return {
      matches: ((matches.data ?? []) as KbMatch[]).map((row) => ({
        id: row.id,
        title: row.title,
        body: row.body,
        similarity: row.similarity,
      })),
      privateShared: parsePrivateShared(privateShared.data ?? []),
    };
  }

  // The unit of the conversation under RLS: the model never names a unit.
  async function conversationUnitId(db: SupabaseClient): Promise<string> {
    const conversation = await db
      .from("conversation")
      .select("property_unit_id")
      .eq("id", ids.conversationId)
      .maybeSingle();
    failOn(conversation.error, "reading the conversation");
    const unitId = (conversation.data as { property_unit_id: string | null } | null)
      ?.property_unit_id;
    if (!unitId) {
      throw new Error("[tenant-agent] the conversation has no unit");
    }
    return unitId;
  }

  // An unknown shape or error code throws, so the step retries and the run falls back.
  async function checkAvailability(checkIn: string, checkOut: string): Promise<AvailabilityResult> {
    const db = client();
    const unitId = await conversationUnitId(db);
    const { data, error } = await db.rpc("check_availability", {
      unit_id: unitId,
      check_in: checkIn,
      check_out: checkOut,
    });
    failOn(error, "checking availability");
    const parsed = availabilityRowSchema.safeParse(data);
    if (!parsed.success) {
      throw new Error("[tenant-agent] check_availability returned an unexpected result");
    }
    const row = parsed.data;
    if ("error" in row) {
      return { ok: false, error: row.error };
    }
    return {
      ok: true,
      available: row.available,
      overlapping: row.overlapping.map((range) => ({
        start: range.start_date,
        end: range.end_date,
      })),
      calendarSyncedAt: row.calendar_synced_at,
      feedCount: row.feed_count,
      calendarDegraded: row.calendar_degraded,
    };
  }

  async function quoteStay(
    checkIn: string,
    checkOut: string,
    guests: number,
  ): Promise<QuoteResult> {
    const db = client();
    const unitId = await conversationUnitId(db);
    const { data, error } = await db.rpc("quote_stay", {
      unit_id: unitId,
      check_in: checkIn,
      check_out: checkOut,
      guests,
    });
    failOn(error, "quoting the stay");
    const parsed = quoteRowSchema.safeParse(data);
    if (!parsed.success) {
      throw new Error("[tenant-agent] quote_stay returned an unexpected result");
    }
    const row = parsed.data;
    if ("error" in row) {
      return { ok: false, error: row.error };
    }
    return {
      ok: true,
      nights: row.nights,
      nightly: row.nightly.map((night) => ({
        date: night.date,
        priceCents: night.price_cents,
        period: night.period,
      })),
      totalCents: row.total_cents,
      currency: row.currency,
    };
  }

  // Whether the conversation's unit takes bookings (its tenant has a ready Connect account, issue
  // #162). An error or a non-boolean throws, so the step retries.
  async function unitBookable(): Promise<{ unitId: string; bookable: boolean }> {
    const db = client();
    const unitId = await conversationUnitId(db);
    const { data, error } = await db.rpc("unit_bookable", { unit_id: unitId });
    failOn(error, "reading whether the unit is bookable");
    if (typeof data !== "boolean") {
      throw new Error("[tenant-agent] unit_bookable returned an unexpected result");
    }
    return { unitId, bookable: data };
  }

  // The last check-out date the booking page accepts for the conversation's unit (YYYY-MM-DD, the
  // database's 90-day rule). An error or a value that is not an ISO date throws, so the step
  // retries.
  async function bookingHorizon(): Promise<string> {
    const db = client();
    const unitId = await conversationUnitId(db);
    const { data, error } = await db.rpc("unit_booking_horizon", { unit_id: unitId });
    failOn(error, "reading the unit's booking horizon");
    if (typeof data !== "string" || !isIsoDate(data)) {
      throw new Error("[tenant-agent] unit_booking_horizon returned an unexpected result");
    }
    return data;
  }

  // The confirmed stays of the conversation's guest on the conversation's unit. An error or a row
  // whose dates are not ISO dates throws, so the step retries.
  async function guestStays(): Promise<StayDates[]> {
    const { data, error } = await client().rpc("conversation_guest_stays");
    failOn(error, "reading the guest's stays");
    if (!Array.isArray(data)) {
      throw new Error("[tenant-agent] conversation_guest_stays returned an unexpected result");
    }
    return data.map((row: { check_in?: unknown; check_out?: unknown }) => {
      if (
        typeof row?.check_in !== "string" ||
        typeof row.check_out !== "string" ||
        !isIsoDate(row.check_in) ||
        !isIsoDate(row.check_out)
      ) {
        throw new Error("[tenant-agent] conversation_guest_stays returned an unexpected result");
      }
      return { checkIn: row.check_in, checkOut: row.check_out };
    });
  }

  // One unanswered_question per guest message: a repeat returns the stored row's id.
  async function escalate(messageId: string, question: string): Promise<string> {
    const { data, error } = await client().rpc("record_unanswered_question", {
      message_id: messageId,
      question,
    });
    failOn(error, "recording the unanswered question");
    const id = (data as { id?: string } | null)?.id;
    if (!id) {
      throw new Error("[tenant-agent] record_unanswered_question returned no row");
    }
    return id;
  }

  async function isEscalated(messageId: string): Promise<boolean> {
    const { data, error } = await client()
      .from("unanswered_question")
      .select("id")
      .eq("message_id", messageId)
      .maybeSingle();
    failOn(error, "reading the escalation");
    return data !== null;
  }

  // Idempotent per guest message: a retried step gets the first answer and counts nothing.
  async function reserveReply(messageId: string): Promise<ReserveResult> {
    const { data, error } = await client().rpc("reserve_reply", { message_id: messageId });
    failOn(error, "reserving the reply");
    const row = data as Partial<ReserveResult> | null;
    if (
      (row?.status !== "reserved" && row?.status !== "limit_reached") ||
      typeof row.used !== "number" ||
      typeof row.included !== "number"
    ) {
      throw new Error("[tenant-agent] reserve_reply returned an unexpected result");
    }
    return { status: row.status, used: row.used, included: row.included };
  }

  // True when this call gave the reserved reply back; false on a repeat or when none was reserved.
  async function releaseReply(messageId: string): Promise<boolean> {
    const { data, error } = await client().rpc("release_reply", { message_id: messageId });
    failOn(error, "releasing the reply");
    return data === true;
  }

  async function recordLlmCall(record: LlmCallRecord): Promise<void> {
    return insertLlmCall(client(), ids.tenantId, record);
  }

  // The tenant's units and its ticked unit-scoped entries, under RLS (tenant-wide, every
  // property). Ticked whole-property entries never reach the model, so they are not sources.
  async function readSecretSources(): Promise<SecretSources> {
    const db = client();
    const ownUnitId = await conversationUnitId(db);
    const [units, entries] = await Promise.all([
      db.from("property_unit").select("id, property_id, name"),
      db
        .from("kb_document")
        .select("id, property_id, property_unit_id, body")
        .eq("secret", true)
        .not("property_unit_id", "is", null),
    ]);
    failOn(units.error, "reading the units");
    failOn(entries.error, "reading the secret entries");
    return {
      ownUnitId,
      units: ((units.data ?? []) as { id: string; property_id: string; name: string }[]).map(
        (unit) => ({ id: unit.id, propertyId: unit.property_id, name: unit.name }),
      ),
      entries: (
        (entries.data ?? []) as {
          id: string;
          property_id: string;
          property_unit_id: string;
          body: string;
        }[]
      ).map((entry) => ({
        id: entry.id,
        propertyId: entry.property_id,
        unitId: entry.property_unit_id,
        body: entry.body,
      })),
    };
  }

  return {
    check,
    load,
    saveReply,
    searchKnowledgeBase,
    checkAvailability,
    quoteStay,
    unitBookable,
    bookingHorizon,
    guestStays,
    escalate,
    isEscalated,
    reserveReply,
    releaseReply,
    recordLlmCall,
    readSecretSources,
  };
}
