import { redirect } from "next/navigation";
import { loadInboxQuestions } from "@/lib/inbox";
import { loadMemberTenants } from "@/lib/profiles";
import { hostHomePath, inboxPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { InboxLiveRefresh } from "@/app/dashboard/inbox/inbox-live-refresh";
import { PageHeader } from "@/app/page-header";

// The open questions the agent handed to the hosts of the caller's tenants (issue #51, D9),
// newest first. RLS decides which questions come back; InboxLiveRefresh renders and keeps them
// live.
export default async function InboxPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${inboxPath}`);
  }
  const tenants = await loadMemberTenants(supabase);
  if (tenants.length === 0) {
    redirect(hostHomePath(0));
  }

  const questions = await loadInboxQuestions(supabase);

  return (
    <main>
      <PageHeader title="Inbox" />
      <InboxLiveRefresh
        questions={questions}
        showTenantName={tenants.length > 1}
        loadedAt={new Date().toISOString()}
      />
    </main>
  );
}
