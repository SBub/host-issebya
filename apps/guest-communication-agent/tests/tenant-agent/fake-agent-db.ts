import { generateKeyPairSync } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type AgentSigningKey, readAgentSigningKey } from "@/tenant-agent/agent-token";

export interface FakeQuery {
  table: string;
  filters: Record<string, unknown>;
  // The patch of an update() or the row of an insert(), when the query is one.
  patch?: Record<string, unknown>;
}

export type FakeResult = { data: unknown; error: { message: string } | null };

// A stand-in for the supabase-js query builder: records the table and eq() filters of each query
// (and the patch of an update() or the row of an insert()) and answers it with resolve(). rpc() calls arrive as table "rpc:<name>" with the args as filters.
// A not(column, operator, value) filter arrives as filters["not.<column>"] = "<operator>.<value>".
export function fakeClient(resolve: (query: FakeQuery) => FakeResult): SupabaseClient {
  const client = {
    from(table: string) {
      const query: FakeQuery = { table, filters: {} };
      const answer = () => Promise.resolve(resolve(query));
      const chain = {
        select: () => chain,
        update: (patch: Record<string, unknown>) => {
          query.patch = patch;
          return chain;
        },
        insert: (row: Record<string, unknown>) => {
          query.patch = row;
          return chain;
        },
        order: () => chain,
        limit: () => chain,
        eq: (column: string, value: unknown) => {
          query.filters[column] = value;
          return chain;
        },
        not: (column: string, operator: string, value: unknown) => {
          query.filters[`not.${column}`] = `${operator}.${String(value)}`;
          return chain;
        },
        maybeSingle: answer,
        single: answer,
        then: (
          onFulfilled: (value: FakeResult) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => answer().then(onFulfilled, onRejected),
      };
      return chain;
    },
    rpc(name: string, args: Record<string, unknown>) {
      return Promise.resolve(resolve({ table: `rpc:${name}`, filters: args }));
    },
  };
  return client as unknown as SupabaseClient;
}

export function testSigningKey(): AgentSigningKey {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return readAgentSigningKey({
    SUPABASE_AGENT_JWT_PRIVATE_JWK: JSON.stringify({
      ...privateKey.export({ format: "jwk" }),
      kid: "test-kid",
    }),
  });
}

export const IDS = {
  tenantId: "00000000-0000-0000-0000-00000000000a",
  conversationId: "00000000-0000-0000-0004-00000000000a",
  messageId: "00000000-0000-0000-0005-00000000000a",
  unitId: "00000000-0000-0000-0002-00000000000a",
  propertyId: "00000000-0000-0000-0001-00000000000a",
  replyId: "00000000-0000-0000-0005-0000000000aa",
  questionId: "00000000-0000-0000-0008-00000000000a",
};

export interface FakeState {
  chatAvailable: boolean;
  unitId: string | null;
  newestGuestMessageId: string;
  answered: boolean;
  messageExists: boolean;
  // Whether the message was sent on the Free plan; false by default.
  toHost?: boolean;
  escalated?: boolean;
  kbMatches?: { id: string; title: string; body: string; similarity: number }[];
  // The rows of match_kb_private_shared; none by default.
  kbPrivateShared?: { id: string; rank: number }[];
  // The answer of reserve_reply; reserved by default.
  reserve?: { status: "reserved" | "limit_reached"; used: number; included: number };
  // Whether release_reply finds a reserved event; true by default.
  releasable?: boolean;
  // Rows inserted into llm_call.
  llmCalls?: Record<string, unknown>[];
  // An error for every llm_call insert.
  llmCallError?: string;
  // Every rpc name in call order.
  calls?: string[];
  // The content of the latest guest message; "What time is check-in?" by default.
  guestText?: string;
  // Guest messages before the latest one, oldest first.
  earlierGuestTexts?: string[];
  // The raw jsonb of check_availability and quote_stay; defaults below.
  availability?: unknown;
  quote?: unknown;
  // The raw result of unit_bookable (false by default) and an error for it.
  bookable?: unknown;
  bookableError?: string;
  // The raw result of unit_booking_horizon ("2027-03-16" by default) and an error for it.
  horizon?: unknown;
  horizonError?: string;
  // The rows of conversation_guest_stays (none by default) and an error for it.
  guestStays?: unknown;
  guestStaysError?: string;
  // The rows readSecretSources reads: the tenant's units and its secret entries; empty by default.
  secretUnits?: { id: string; property_id: string; name: string }[];
  secretEntries?: {
    id: string;
    property_id: string;
    property_unit_id: string | null;
    body: string;
  }[];
}

export const FRESH_AVAILABILITY = {
  available: true,
  overlapping: [],
  calendar_synced_at: "2026-12-14T11:00:00+00:00",
  feed_count: 1,
  calendar_degraded: false,
};

export const THREE_NIGHT_QUOTE = {
  nights: 3,
  nightly: [
    { date: "2027-02-03", price_cents: 10000, period: null },
    { date: "2027-02-04", price_cents: 10000, period: null },
    { date: "2027-02-05", price_cents: 10000, period: null },
  ],
  total_cents: 30000,
  currency: "EUR",
};

export function happyState(): FakeState {
  return {
    chatAvailable: true,
    unitId: IDS.unitId,
    newestGuestMessageId: IDS.messageId,
    answered: false,
    messageExists: true,
  };
}

// Answers the queries createAgentStore makes, from a small mutable state.
export function resolverFor(state: FakeState) {
  return (query: FakeQuery): FakeResult => {
    const ok = (data: unknown): FakeResult => ({ data, error: null });
    const f = query.filters;
    if (query.table.startsWith("rpc:")) {
      state.calls = [...(state.calls ?? []), query.table];
    }
    switch (query.table) {
      case "conversation":
        return ok({
          id: IDS.conversationId,
          property_id: IDS.propertyId,
          property_unit_id: state.unitId,
        });
      case "message":
        if ("id" in f) {
          return ok(state.messageExists ? { id: f.id, to_host: state.toHost ?? false } : null);
        }
        if ("reply_to_message_id" in f) return ok(state.answered ? [{ id: IDS.replyId }] : []);
        if (f.role === "guest") return ok([{ id: state.newestGuestMessageId }]);
        return ok([
          {
            role: "guest",
            content: state.guestText ?? "What time is check-in?",
            created_at: "2026-12-14T12:00:00Z",
          },
          { role: "assistant", content: "Hello!", created_at: "2026-12-14T11:00:00Z" },
          ...(state.earlierGuestTexts ?? [])
            .map((content, index) => ({
              role: "guest",
              content,
              created_at: `2026-12-14T10:${String(index).padStart(2, "0")}:00Z`,
            }))
            .reverse(),
        ]);
      case "property_unit":
        if (!("id" in f)) return ok(state.secretUnits ?? []);
        return ok({
          name: "Unit A",
          type: "apartment",
          description: null,
          max_guests: 2,
          nightly_price_cents: 10000,
          currency: "EUR",
          check_in_time: "15:00:00",
          check_out_time: "11:00:00",
          amenities: ["wifi"],
          house_rules: null,
        });
      case "property":
        return ok({ name: "Property A", timezone: "Europe/Lisbon" });
      case "rpc:unit_chat_available":
        return ok(state.chatAvailable);
      case "rpc:match_kb":
        return ok(state.kbMatches ?? []);
      case "rpc:match_kb_private_shared":
        return ok(state.kbPrivateShared ?? []);
      case "rpc:check_availability":
        return ok(state.availability ?? FRESH_AVAILABILITY);
      case "rpc:quote_stay":
        return ok(state.quote ?? THREE_NIGHT_QUOTE);
      case "rpc:unit_bookable":
        return state.bookableError
          ? { data: null, error: { message: state.bookableError } }
          : ok(state.bookable ?? false);
      case "rpc:unit_booking_horizon":
        return state.horizonError
          ? { data: null, error: { message: state.horizonError } }
          : ok("horizon" in state ? state.horizon : "2027-03-16");
      case "rpc:conversation_guest_stays":
        return state.guestStaysError
          ? { data: null, error: { message: state.guestStaysError } }
          : ok("guestStays" in state ? state.guestStays : []);
      case "rpc:save_assistant_reply":
        return ok({ id: IDS.replyId });
      case "rpc:record_unanswered_question":
        state.escalated = true;
        return ok({ id: IDS.questionId, message_id: f.message_id, question: f.question });
      case "rpc:reserve_reply":
        return ok(state.reserve ?? { status: "reserved", used: 1, included: 500 });
      case "rpc:release_reply": {
        const released = state.releasable ?? true;
        state.releasable = false;
        return ok(released);
      }
      case "llm_call":
        if (state.llmCallError) {
          return { data: null, error: { message: state.llmCallError } };
        }
        state.llmCalls = [...(state.llmCalls ?? []), query.patch ?? {}];
        return ok(null);
      case "kb_document":
        if (f.secret === true) {
          const rows = state.secretEntries ?? [];
          return ok(
            f["not.property_unit_id"] === "is.null"
              ? rows.filter((row) => row.property_unit_id !== null)
              : rows,
          );
        }
        return { data: null, error: { message: "unexpected kb_document read" } };
      case "unanswered_question":
        return ok(state.escalated ? { id: IDS.questionId } : null);
      default:
        return { data: null, error: { message: `unexpected ${query.table}` } };
    }
  };
}
