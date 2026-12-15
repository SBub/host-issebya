import type { SupabaseClient } from "@supabase/supabase-js";
import { MESSAGE_COLUMNS, type MessageRow } from "@/lib/chat-thread";

// Subscribes the browser to the inserts of one conversation and reloads its messages every time
// the channel reports SUBSCRIBED: Realtime-js does so on the first join and on every rejoin after
// a reconnect, so a row inserted between the server render and the join, or while disconnected,
// still reaches the thread. Every row goes to onRow; the thread reducer merges by message id and
// matches a pending send by client_message_id, so re-delivered rows are no-ops. Realtime and the
// reload both apply the message SELECT policies. Returns the cleanup.
export function subscribeToThread(
  supabase: SupabaseClient,
  conversationId: string,
  onRow: (row: MessageRow) => void,
): () => void {
  let channel: ReturnType<SupabaseClient["channel"]> | null = null;
  let cancelled = false;

  async function reload() {
    const { data, error } = await supabase
      .from("message")
      .select(MESSAGE_COLUMNS)
      .eq("conversation_id", conversationId)
      .order("created_at")
      .order("id");
    // A failed reload is left alone: the next SUBSCRIBED or a page reload retries, and the
    // server pages route auth errors.
    if (cancelled || error || !data) return;
    for (const row of data as MessageRow[]) {
      onRow(row);
    }
  }

  void supabase.auth.getSession().then(({ data: { session } }) => {
    if (cancelled || !session) return;
    void supabase.realtime.setAuth(session.access_token);
    channel = supabase
      .channel(`message:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          if (!cancelled) onRow(payload.new as MessageRow);
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED" && !cancelled) void reload();
      });
  });

  return () => {
    cancelled = true;
    if (channel) {
      void supabase.removeChannel(channel);
    }
  };
}
