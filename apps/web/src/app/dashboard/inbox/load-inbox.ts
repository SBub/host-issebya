import type { SupabaseClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import {
  HOST_INBOX_SELECT,
  inboxConversations,
  type HostInboxConversation,
  type InboxConversation,
} from "@/lib/host-inbox";
import { loadMemberTenants, type MemberTenant } from "@/lib/profiles";
import { hostHomePath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";

// Every guest conversation of the caller's tenants, in one query under RLS with the host's own
// session: the unit's name, the last message and the open questions are embedded, so no N+1 reads.
// The status filter drops closed questions from the embedded rows, never a conversation. The tenant
// filter is needed although RLS decides: a member who is also a guest elsewhere can read those
// threads through the guest policy, and they do not belong in the host's inbox.
export async function loadInboxConversations(
  supabase: SupabaseClient,
  tenants: MemberTenant[],
): Promise<InboxConversation[]> {
  const { data, error, status } = await supabase
    .from("conversation")
    .select(HOST_INBOX_SELECT)
    .in(
      "tenant_id",
      tenants.map((tenant) => tenant.id),
    )
    .eq("unanswered_question.status", "open")
    .order("created_at", { ascending: false })
    .order("created_at", { referencedTable: "message", ascending: false })
    .order("id", { referencedTable: "message", ascending: false })
    .limit(1, { referencedTable: "message" });
  if (error) {
    return failOnDbError({ status, error }, "Could not load the inbox");
  }
  return inboxConversations(
    // Without generated types the client reads the to-one property_unit as an array.
    (data ?? []) as unknown as HostInboxConversation[],
    new Map(tenants.map((tenant) => [tenant.id, tenant.name])),
  );
}

// What both inbox pages start with: a visitor goes to login (and back to loginNext), a login
// without a membership to the host home.
export async function loadHostInbox(
  loginNext: string,
): Promise<{ supabase: SupabaseClient; conversations: InboxConversation[] }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${loginNext}`);
  }
  const tenants = await loadMemberTenants(supabase);
  if (tenants.length === 0) {
    redirect(hostHomePath(0));
  }
  return { supabase, conversations: await loadInboxConversations(supabase, tenants) };
}
