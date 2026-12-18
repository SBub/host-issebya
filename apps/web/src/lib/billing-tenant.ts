import type { SupabaseClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { loadMemberships } from "@/lib/host-content";
import { canManageBilling } from "@/lib/permissions";
import { planPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";

export type OwnedTenant = { id: string; plan: string; stripe_customer_id: string | null };

// The tenant the caller owns (one per login), read under RLS. The Plan and Payouts pages and their
// actions take the tenant only from here, never from the browser. No user: login (back to next);
// not an owner: the dashboard.
export async function loadOwnedTenant(
  supabase: SupabaseClient,
  next: string = planPath,
): Promise<{ tenant: OwnedTenant; email: string | null }> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }
  const memberships = await loadMemberships(supabase, user.id);
  const owned = memberships.find((membership) => canManageBilling(membership.role));
  if (!owned) {
    redirect("/dashboard");
  }
  const { data, error, status } = await supabase
    .from("tenant")
    .select("id, plan, stripe_customer_id")
    .eq("id", owned.tenant_id)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the tenant");
  }
  if (!data) {
    redirect("/dashboard");
  }
  return { tenant: data as OwnedTenant, email: user.email ?? null };
}
