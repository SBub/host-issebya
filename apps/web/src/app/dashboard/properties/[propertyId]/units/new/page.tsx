import { Box, Card, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { loadPropertyForEdit } from "@/lib/host-content";
import { loadPlatformFeeBps } from "@/lib/platform-fee-loader";
import { loadTenantPlan } from "@/lib/profiles";
import { propertyPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { UnitForm } from "@/app/dashboard/unit-form";
import { createUnitAction } from "@/app/dashboard/units/actions";
import { PageHeader } from "@/app/page-header";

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
  const feeBps = await loadPlatformFeeBps(supabase);
  const plan = await loadTenantPlan(supabase, loaded.property.tenant_id);

  return (
    <main>
      <Box mb="3">
        <Link asChild size="2">
          <NextLink href={propertyPath(propertyId)}>Back to {loaded.property.name}</NextLink>
        </Link>
      </Box>
      <PageHeader title={`Add a unit to ${loaded.property.name}`} />
      <Card size="3" mb="5">
        <UnitForm
          action={createUnitAction.bind(null, propertyId)}
          initial={NEW_UNIT_VALUES}
          submitLabel="Create unit"
          feeBps={feeBps}
          plan={plan}
        />
      </Card>
    </main>
  );
}
