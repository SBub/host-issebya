import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  type AgentSigningKey,
  type AgentTokenIds,
  mintAgentToken,
} from "@/tenant-agent/agent-token";
import { toPgVector } from "@/tenant-agent/embeddings";
import { insertLlmCall, type LlmCallRecord } from "@/tenant-agent/llm-calls";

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

export type SkipReason = "chat_off" | "newer_message" | "already_answered" | "not_found";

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

// One reply of the tenant's monthly allowance (see reserve_reply in supabase/migrations).
export interface ReserveResult {
  status: "reserved" | "limit_reached";
  used: number;
  included: number;
}

export interface AgentStore {
  check(messageId: string): Promise<CheckResult>;
  load(): Promise<ReplyContext>;
  saveReply(replyToMessageId: string, content: string, turn: ReplyTurn): Promise<string>;
  searchKnowledgeBase(queryEmbedding: number[]): Promise<KbMatch[]>;
  escalate(messageId: string, question: string): Promise<string>;
  isEscalated(messageId: string): Promise<boolean>;
  reserveReply(messageId: string): Promise<ReserveResult>;
  releaseReply(messageId: string): Promise<boolean>;
  recordLlmCall(record: LlmCallRecord): Promise<void>;
}

const THREAD_LIMIT = 20;

export function failOn(error: { message: string } | null, what: string): void {
  if (error) {
    throw new Error(`[tenant-agent] ${what} failed: ${error.message}`);
  }
}

// The unit and property facts of a conversation, read under the caller's RLS (a conversation token).
export async function readUnitFacts(
  db: SupabaseClient,
  conversationId: string,
): Promise<UnitFacts> {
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
      .select("id")
      .eq("id", messageId)
      .eq("role", "guest")
      .maybeSingle();
    failOn(target.error, "reading the guest message");
    if (!target.data) {
      return { outcome: "skip", reason: "not_found" };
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
  async function searchKnowledgeBase(queryEmbedding: number[]): Promise<KbMatch[]> {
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
      return [];
    }

    const { data, error } = await db.rpc("match_kb", {
      query_embedding: toPgVector(queryEmbedding),
      property_id: scope.property_id,
      property_unit_id: scope.property_unit_id,
    });
    failOn(error, "searching the knowledge base");
    return ((data ?? []) as KbMatch[]).map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      similarity: row.similarity,
    }));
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

  return {
    check,
    load,
    saveReply,
    searchKnowledgeBase,
    escalate,
    isEscalated,
    reserveReply,
    releaseReply,
    recordLlmCall,
  };
}
