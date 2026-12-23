import type { SupabaseClient } from "@supabase/supabase-js";
import { BPS_DENOMINATOR } from "@/lib/platform-fee";
import { failOnDbError } from "@/lib/supabase/db-failure";

// The current platform fee in basis points. Never falls back to a default: a guessed rate would
// show the host a wrong payout. Separate from platform-fee.ts because failOnDbError is server-only.
export async function loadPlatformFeeBps(supabase: SupabaseClient): Promise<number> {
  const { data, error, status } = await supabase.rpc("platform_fee_bps");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the platform fee");
  }
  const feeBps: unknown = data;
  if (
    typeof feeBps !== "number" ||
    !Number.isInteger(feeBps) ||
    feeBps < 0 ||
    feeBps > BPS_DENOMINATOR
  ) {
    throw new Error("Could not load the platform fee: unexpected value");
  }
  return feeBps;
}
