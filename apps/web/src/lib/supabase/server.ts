import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { supabaseEnv } from "@/lib/env";
import { retryIssuedAtFuture } from "@/lib/supabase/retry-fetch";

// A Supabase client acting as the logged-in user (anon key plus the session cookies).
export async function createClient() {
  // cookies() first: it marks the route dynamic, so `next build` never prerenders it without env.
  const cookieStore = await cookies();
  const { url, anonKey } = supabaseEnv();

  return createServerClient(url, anonKey, {
    // PostgREST can reject a token in its issue second; see retry-fetch.ts.
    global: { fetch: retryIssuedAtFuture(fetch) },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server Components cannot set cookies; the proxy refreshes the session instead.
        }
      },
    },
  });
}
