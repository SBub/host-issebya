import Link from "next/link";
import { notFound } from "next/navigation";
import { loadPropertyForEdit } from "@/lib/host-content";
import { propertyPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { KbForm } from "@/app/dashboard/kb-form";
import { createKbAction, createKbDraftAction } from "@/app/dashboard/kb/actions";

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
      <p>
        <Link href={propertyPath(propertyId)}>Back to {loaded.property.name}</Link>
      </p>
      <h1>Add a knowledge base entry to {loaded.property.name}</h1>
      <KbForm
        action={createKbAction.bind(null, propertyId)}
        initial={{ title: "", body: "", applies_to: "", secret: "" }}
        units={loaded.units}
        submitLabel="Create entry"
        splitAction={createKbDraftAction.bind(null, propertyId)}
      />
    </main>
  );
}
