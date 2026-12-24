import { Box, Card, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { redirect } from "next/navigation";
import { loadKbEntries } from "@/lib/host-content";
import { loadMemberTenants } from "@/lib/profiles";
import { hostHomePath, kbListPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { KbEntryList } from "@/app/dashboard/kb-entry-list";
import { PageHeader } from "@/app/page-header";

// Every knowledge base entry of the caller's tenants, those to review first (issue #279). RLS
// decides which entries come back. Adding and deleting stay on the property page.
export default async function KbListPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${kbListPath}`);
  }
  const tenants = await loadMemberTenants(supabase);
  if (tenants.length === 0) {
    redirect(hostHomePath(0));
  }

  const entries = await loadKbEntries(supabase);

  return (
    <main>
      <Box mb="3">
        <Link asChild size="2">
          <NextLink href="/dashboard">Back to the dashboard</NextLink>
        </Link>
      </Box>
      <PageHeader
        title="Knowledge base"
        description="What the AI assistant knows about your properties. Confirm the entries that are still true and edit the ones that changed."
      />
      <Card size="3" mb="5">
        <KbEntryList
          entries={entries.map((entry) => ({
            id: entry.id,
            title: entry.title,
            place: [
              entry.property?.name,
              entry.property_unit_id ? (entry.property_unit?.name ?? "One unit") : "Whole property",
            ]
              .filter(Boolean)
              .join(", "),
            confirmedAt: entry.confirmed_at,
            reviewDue: entry.kb_review_due,
          }))}
          canDelete={false}
        />
      </Card>
    </main>
  );
}
