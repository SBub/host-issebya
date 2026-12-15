import { createBrowserClient } from "@supabase/ssr";
import { supabaseEnv } from "@/lib/env";

// A Supabase client in the browser acting as the logged-in user: the anon key plus the session
// cookies set by the server client. Never the service role key. Used for Realtime and the thread
// reload only (reads); every write goes through a server action.
export function createClient() {
  const { url, anonKey } = supabaseEnv();
  return createBrowserClient(url, anonKey);
}
