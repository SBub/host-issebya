import type { SupabaseClient } from "@supabase/supabase-js";

// Client-safe (no server imports): the server layout and the browser badge both count with it.
// The conversations of the caller's tenants with at least one open question, for the navigation
// badge: conversations, not questions, so the number matches the waiting rows of the inbox list.
// No tenant filter: RLS decides. Null on an error: the badge is a hint, never a reason to fail a
// page.
export async function countWaitingConversations(supabase: SupabaseClient): Promise<number | null> {
  const { data, error } = await supabase
    .from("unanswered_question")
    .select("conversation_id")
    .eq("status", "open");
  return error ? null : new Set(data.map((row) => row.conversation_id)).size;
}

// A change of one question (its id and, when the payload carries it, its status), or null for a
// (re)join, which carries no row.
export type QuestionChange = { id: string; status: string | null } | null;

function changeFromPayload(payload: {
  new?: Record<string, unknown> | null;
  old?: Record<string, unknown> | null;
}): QuestionChange {
  const row = payload.new && "id" in payload.new ? payload.new : payload.old;
  const id = row?.id;
  if (typeof id !== "string") return null;
  const status = row?.status;
  return { id, status: typeof status === "string" ? status : null };
}

// Calls onChange on every SUBSCRIBED (first join and every rejoin after a reconnect) with null, and
// on every change of public.unanswered_question the caller may see (Realtime applies the select
// policies) with that change. skipFirstJoin skips the first SUBSCRIBED only, for a caller whose
// data was just rendered; rejoins still call back. newMessages also calls back, with null, on every
// new message the caller may read. Each consumer passes its own topic: the badge
// and the inbox list share one browser client in the same tab. Nothing is called after the
// returned cleanup.
export function subscribeToQuestionChanges(
  supabase: SupabaseClient,
  topic: string,
  onChange: (change: QuestionChange) => void,
  options: { skipFirstJoin?: boolean; newMessages?: boolean } = {},
): () => void {
  let channel: ReturnType<SupabaseClient["channel"]> | null = null;
  let cancelled = false;
  let joined = false;

  void supabase.auth.getSession().then(({ data: { session } }) => {
    if (cancelled || !session) return;
    void supabase.realtime.setAuth(session.access_token);
    channel = supabase
      .channel(topic)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "unanswered_question" },
        (payload) => {
          if (!cancelled) onChange(changeFromPayload(payload));
        },
      );
    if (options.newMessages) {
      channel.on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "message" },
        () => {
          if (!cancelled) onChange(null);
        },
      );
    }
    channel.subscribe((status) => {
      if (status !== "SUBSCRIBED" || cancelled) return;
      const first = !joined;
      joined = true;
      if (first && options.skipFirstJoin) return;
      onChange(null);
    });
  });

  return () => {
    cancelled = true;
    if (channel) {
      void supabase.removeChannel(channel);
    }
  };
}

// Keeps the inbox badge live: recounts the caller's waiting conversations on every question
// change. A failed recount is left alone: the next change or a page load retries. Returns the
// cleanup.
export function subscribeToWaitingConversations(
  supabase: SupabaseClient,
  onCount: (count: number) => void,
): () => void {
  let cancelled = false;

  async function recount() {
    const count = await countWaitingConversations(supabase);
    if (!cancelled && count !== null) onCount(count);
  }

  const unsubscribe = subscribeToQuestionChanges(supabase, "unanswered_question:open", () => {
    void recount();
  });
  return () => {
    cancelled = true;
    unsubscribe();
  };
}
