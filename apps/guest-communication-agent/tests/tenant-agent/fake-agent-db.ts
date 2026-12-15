import { generateKeyPairSync } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type AgentSigningKey, readAgentSigningKey } from "@/tenant-agent/agent-token";

export interface FakeQuery {
  table: string;
  filters: Record<string, unknown>;
  // The patch of an update(), when the query is one.
  patch?: Record<string, unknown>;
}

export type FakeResult = { data: unknown; error: { message: string } | null };

// A stand-in for the supabase-js query builder: records the table and eq() filters of each query
// (and the patch of an update()) and answers it with resolve(). rpc() calls arrive as table "rpc:<name>" with the args as filters.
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
        order: () => chain,
        limit: () => chain,
        eq: (column: string, value: unknown) => {
          query.filters[column] = value;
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
  escalated?: boolean;
  kbMatches?: { id: string; title: string; body: string; similarity: number }[];
}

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
    switch (query.table) {
      case "conversation":
        return ok({
          id: IDS.conversationId,
          property_id: IDS.propertyId,
          property_unit_id: state.unitId,
        });
      case "message":
        if ("id" in f) return ok(state.messageExists ? { id: f.id } : null);
        if ("reply_to_message_id" in f) return ok(state.answered ? [{ id: IDS.replyId }] : []);
        if (f.role === "guest") return ok([{ id: state.newestGuestMessageId }]);
        return ok([
          { role: "guest", content: "What time is check-in?", created_at: "2026-12-14T12:00:00Z" },
          { role: "assistant", content: "Hello!", created_at: "2026-12-14T11:00:00Z" },
        ]);
      case "property_unit":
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
      case "rpc:save_assistant_reply":
        return ok({ id: IDS.replyId });
      case "rpc:record_unanswered_question":
        state.escalated = true;
        return ok({ id: IDS.questionId, message_id: f.message_id, question: f.question });
      case "unanswered_question":
        return ok(state.escalated ? { id: IDS.questionId } : null);
      default:
        return { data: null, error: { message: `unexpected ${query.table}` } };
    }
  };
}
