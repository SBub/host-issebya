import { Box, Card, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import { kbFormValues } from "@/lib/form-values";
import { loadKbForEdit, loadMemberships } from "@/lib/host-content";
import { lastConfirmedText } from "@/lib/kb-review";
import { canDelete, roleFor } from "@/lib/permissions";
import { kbPath, propertyPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { KbForm } from "@/app/dashboard/kb-form";
import { createKbDraftAction, deleteKbAction, updateKbAction } from "@/app/dashboard/kb/actions";
import { PageHeader } from "@/app/page-header";

export default async function KbPage({ params }: { params: Promise<{ kbId: string }> }) {
  const { kbId } = await params;
  if (!isUuid(kbId)) {
    notFound();
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(kbPath(kbId))}`);
  }

  const loaded = await loadKbForEdit(supabase, kbId);
  if (!loaded) {
    notFound();
  }
  const { entry, units } = loaded;
  const role = roleFor(await loadMemberships(supabase, user.id), entry.tenant_id);
  if (!role) {
    notFound();
  }

  return (
    <main>
      <Box mb="3">
        <Link asChild size="2">
          <NextLink href={propertyPath(entry.property_id)}>Back to the property</NextLink>
        </Link>
      </Box>
      <PageHeader title={entry.title} description={lastConfirmedText(entry.confirmed_at)} />
      <Card size="3" mb="5">
        <KbForm
          action={updateKbAction.bind(null, entry.id)}
          initial={kbFormValues(entry)}
          initialUpdatedAt={entry.updated_at}
          units={units}
          submitLabel="Save entry"
          splitAction={createKbDraftAction.bind(null, entry.property_id)}
          deleteAction={canDelete(role) ? deleteKbAction.bind(null, entry.id) : undefined}
        />
      </Card>
    </main>
  );
}
