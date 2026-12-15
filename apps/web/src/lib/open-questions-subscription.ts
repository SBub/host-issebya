import type { SupabaseClient } from "@supabase/supabase-js";

// Client-safe (no server imports): the server layout and the browser badge both count with it.
// The open questions of the caller's tenants, for the navigation badge. No tenant filter: RLS
// decides. Null on an error: the badge is a hint, never a reason to fail a page.
export async function countOpenQuestions(supabase: SupabaseClient): Promise<number | null> {
  const { count, error } = await supabase
    .from("unanswered_question")
    .select("id", { count: "exact", head: true })
    .eq("status", "open");
  return error ? null : (count ?? 0);
}

// Keeps the inbox badge live: recounts the caller's open questions on every SUBSCRIBED (first join
// and every rejoin after a reconnect) and on every change of public.unanswered_question. Realtime
// and the count both apply the select policies, so only the caller's tenants count. A failed
// recount is left alone: the next change or a page load retries. Returns the cleanup.
export function subscribeToOpenQuestions(
  supabase: SupabaseClient,
  onCount: (count: number) => void,
): () => void {
  let channel: ReturnType<SupabaseClient["channel"]> | null = null;
  let cancelled = false;

  async function recount() {
    const count = await countOpenQuestions(supabase);
    if (!cancelled && count !== null) onCount(count);
  }

  void supabase.auth.getSession().then(({ data: { session } }) => {
    if (cancelled || !session) return;
    void supabase.realtime.setAuth(session.access_token);
    channel = supabase
      .channel("unanswered_question:open")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "unanswered_question" },
        () => {
          if (!cancelled) void recount();
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED" && !cancelled) void recount();
      });
  });

  return () => {
    cancelled = true;
    if (channel) {
      void supabase.removeChannel(channel);
    }
  };
}
