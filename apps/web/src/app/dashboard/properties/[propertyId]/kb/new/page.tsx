import { Box, Card, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { loadPropertyForEdit } from "@/lib/host-content";
import { propertyPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { KbForm } from "@/app/dashboard/kb-form";
import { createKbAction, createKbDraftAction } from "@/app/dashboard/kb/actions";
import { PageHeader } from "@/app/page-header";

export default async function NewKbPage({ params }: { params: Promise<{ propertyId: string }> }) {
  const { propertyId } = await params;
  if (!isUuid(propertyId)) {
    notFound();
  }
  const supabase = await createClient();
  const loaded = await loadPropertyForEdit(supabase, propertyId);
  if (!loaded) {
    notFound();
  }

  return (
    <main>
      <Box mb="3">
        <Link asChild size="2">
          <NextLink href={propertyPath(propertyId)}>Back to {loaded.property.name}</NextLink>
        </Link>
      </Box>
      <PageHeader title={`Add a knowledge base entry to ${loaded.property.name}`} />
      <Card size="3" mb="5">
        <KbForm
          action={createKbAction.bind(null, propertyId)}
          initial={{ title: "", body: "", applies_to: "", secret: "" }}
          units={loaded.units}
          submitLabel="Create entry"
          splitAction={createKbDraftAction.bind(null, propertyId)}
        />
      </Card>
    </main>
  );
}
