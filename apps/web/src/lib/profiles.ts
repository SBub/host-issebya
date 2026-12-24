import type { SupabaseClient } from "@supabase/supabase-js";
import { failOnDbError } from "@/lib/supabase/db-failure";

// Data loaders behind the host and guest profiles, shared by the pages and the integration test.
// Every query runs as the logged-in user; RLS decides what comes back. An auth error signs the user
// out (failOnDbError); any other error throws.

export type MemberTenant = { id: string; name: string; plan: string };

// The tenants the caller belongs to. No tenant filter on purpose: RLS returns only those.
export async function loadMemberTenants(supabase: SupabaseClient): Promise<MemberTenant[]> {
  const { data, error, status } = await supabase
    .from("tenant")
    .select("id, name, plan")
    .order("name");
  if (error) {
    return failOnDbError({ status, error }, "Could not load tenants");
  }
  return data;
}

// The plan of a tenant the caller belongs to; "free" when RLS hides it.
export async function loadTenantPlan(supabase: SupabaseClient, tenantId: string): Promise<string> {
  const { data, error, status } = await supabase
    .from("tenant")
    .select("plan")
    .eq("id", tenantId)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the plan");
  }
  return data?.plan ?? "free";
}

// The user_id filter is required: members see every membership of their tenants.
export async function isMember(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error, status } = await supabase
    .from("tenant_member")
    .select("tenant_id")
    .eq("user_id", userId)
    .limit(1);
  if (error) {
    return failOnDbError({ status, error }, "Could not load memberships");
  }
  return data.length > 0;
}

export async function ownsTenant(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error, status } = await supabase
    .from("tenant_member")
    .select("tenant_id")
    .eq("user_id", userId)
    .eq("role", "owner")
    .limit(1);
  if (error) {
    return failOnDbError({ status, error }, "Could not load memberships");
  }
  return data.length > 0;
}

// The caller's own guest row. The user_id filter is required: members see the guests of their
// tenant's conversations.
export async function loadGuestProfile(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ id: string } | null> {
  const { data, error, status } = await supabase
    .from("guest")
    .select("id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the guest profile");
  }
  return data;
}

export async function hasGuestProfile(supabase: SupabaseClient, userId: string): Promise<boolean> {
  return (await loadGuestProfile(supabase, userId)) !== null;
}

// Whether the caller is a member (owner or staff) of the unit's tenant. Members can select their
// tenant's units; guests and other hosts cannot, so RLS alone decides. No tenant filter.
export async function isOwnUnit(supabase: SupabaseClient, unitId: string): Promise<boolean> {
  const { data, error, status } = await supabase
    .from("property_unit")
    .select("id")
    .eq("id", unitId)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the unit");
  }
  return data !== null;
}
