// Read at call time, never at module top level, so `next build` without env does not throw.
export function supabaseEnv(): { url: string; anonKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set (see apps/web/.env.example)");
  }
  if (!anonKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_ANON_KEY is not set (see apps/web/.env.example)");
  }
  return { url, anonKey };
}

// The public base URL of this app without trailing slashes, or null when WEB_APP_URL is unset.
// Server only (never NEXT_PUBLIC_), read at call time.
export function webAppUrl(): string | null {
  const url = process.env.WEB_APP_URL?.replace(/\/+$/, "");
  return url ? url : null;
}

// The M4.3 booking flow (/book, /trips) is on only when BOOKINGS_ENABLED is exactly "true".
// Server only (never NEXT_PUBLIC_), read at call time.
export function bookingsEnabled(): boolean {
  return process.env.BOOKINGS_ENABLED === "true";
}
