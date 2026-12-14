import Link from "next/link";
import { notFound } from "next/navigation";
import { loadPropertyForEdit } from "@/lib/host-content";
import { propertyPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { UnitForm } from "@/app/dashboard/unit-form";
import { createUnitAction } from "@/app/dashboard/units/actions";

const NEW_UNIT_VALUES = {
  name: "",
  type: "apartment",
  description: "",
  max_guests: "2",
  nightly_price: "",
  currency: "EUR",
  check_in_time: "",
  check_out_time: "",
  amenities: "",
  house_rules: "",
  chat_enabled: "",
};

export default async function NewUnitPage({ params }: { params: Promise<{ propertyId: string }> }) {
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
      <h1>Add a unit to {loaded.property.name}</h1>
      <UnitForm
        action={createUnitAction.bind(null, propertyId)}
        initial={NEW_UNIT_VALUES}
        submitLabel="Create unit"
      />
    </main>
  );
}
