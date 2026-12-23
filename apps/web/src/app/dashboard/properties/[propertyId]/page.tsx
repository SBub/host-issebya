import { Box, Button, Callout, Card, Flex, Grid, Heading, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import { chatSwitchLabel } from "@/lib/chat-switch-label";
import { propertyFormValues } from "@/lib/form-values";
import { loadMemberships, loadPropertyForEdit, type KbSummary } from "@/lib/host-content";
import { mixedUnitCodesWarning, otherUnitsWarning } from "@/lib/kb-warnings";
import { canCreateKb, canCreateUnit, canDelete, roleFor } from "@/lib/permissions";
import { loadTenantPlan } from "@/lib/profiles";
import {
  KB_SAVED_PARAM,
  kbPath,
  newKbPath,
  newUnitPath,
  propertyPath,
  unitPath,
} from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { CaptureOnMount } from "@/app/analytics/capture-on-mount";
import { deleteKbAction } from "@/app/dashboard/kb/actions";
import { PropertyForm } from "@/app/dashboard/property-form";
import { updatePropertyAction } from "@/app/dashboard/properties/actions";
import { PageHeader } from "@/app/page-header";

// A unit entry naming another unit (ticked or not: a ticked one's codes count as its unit's own in
// the agent's output check), or a whole-property entry with unit codes the host has not marked
// secret.
function existingEntryWarning(entry: KbSummary, units: { id: string; name: string }[]) {
  if (entry.property_unit_id) {
    return otherUnitsWarning({ body: entry.body, appliesTo: entry.property_unit_id, units });
  }
  if (entry.secret) {
    return null;
  }
  return mixedUnitCodesWarning({ body: entry.body, appliesTo: "", units });
}

export default async function PropertyPage({
  params,
  searchParams,
}: {
  params: Promise<{ propertyId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { propertyId } = await params;
  if (!isUuid(propertyId)) {
    notFound();
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(propertyPath(propertyId))}`);
  }

  const loaded = await loadPropertyForEdit(supabase, propertyId);
  if (!loaded) {
    notFound();
  }
  const role = roleFor(await loadMemberships(supabase, user.id), loaded.property.tenant_id);
  if (!role) {
    notFound();
  }
  const { property, units, kb } = loaded;
  const chatLabel = chatSwitchLabel(await loadTenantPlan(supabase, property.tenant_id));
  const unitNames = new Map(units.map((unit) => [unit.id, unit.name]));

  const entrySaved = (await searchParams)[KB_SAVED_PARAM] === "saved";

  return (
    <main>
      {entrySaved ? <CaptureOnMount event="kb_entry_saved" clearParam={KB_SAVED_PARAM} /> : null}
      <Box mb="3">
        <Link asChild size="2">
          <NextLink href="/dashboard">Back to the dashboard</NextLink>
        </Link>
      </Box>
      <PageHeader title={property.name} />
      <Card size="3" mb="5">
        <PropertyForm
          action={updatePropertyAction.bind(null, property.id)}
          initial={propertyFormValues(property)}
          initialUpdatedAt={property.updated_at}
          submitLabel="Save property"
        />
      </Card>

      <Card size="3" mb="5" asChild>
        <section>
          <Heading as="h2" size="4" mb="1">
            Units
          </Heading>
          <Text as="p" size="2" color="gray" mb="4">
            The places guests book. Each unit has its own price, calendar, photos and guest
            messages.
          </Text>
          {units.length > 0 ? (
            <Grid
              asChild
              columns={{ initial: "1", sm: "2" }}
              gap="3"
              p="0"
              m="0"
              style={{ listStyle: "none" }}
            >
              <ul>
                {units.map((unit) => (
                  <li key={unit.id}>
                    <Card size="1">
                      <Flex direction="column" gap="1">
                        <Link asChild weight="medium">
                          <NextLink href={unitPath(unit.id)}>{unit.name}</NextLink>
                        </Link>
                        <Text size="2" color="gray">
                          {chatLabel}: {unit.chat_enabled ? "on" : "off"}
                        </Text>
                      </Flex>
                    </Card>
                  </li>
                ))}
              </ul>
            </Grid>
          ) : (
            <Text as="p" color="gray" size="2">
              No units yet.
            </Text>
          )}
          {canCreateUnit(role) ? (
            <Button asChild variant="soft" mt="3">
              <NextLink href={newUnitPath(property.id)}>Add unit</NextLink>
            </Button>
          ) : null}
        </section>
      </Card>

      <Card size="3" mb="5" asChild>
        <section>
          <Heading as="h2" size="4" mb="1">
            Knowledge base
          </Heading>
          <Text as="p" size="2" color="gray" mb="4">
            What the AI assistant knows about this place. It answers guests from these entries.
          </Text>
          {kb.length > 0 ? (
            <Flex asChild direction="column" gap="3" p="0" m="0" style={{ listStyle: "none" }}>
              <ul>
                {kb.map((entry) => {
                  const warning = existingEntryWarning(entry, units);
                  return (
                    <li key={entry.id}>
                      <Card size="1">
                        <Flex justify="between" align="center" gap="3" wrap="wrap">
                          <Flex gap="2" align="baseline" wrap="wrap">
                            <Link asChild weight="medium">
                              <NextLink href={kbPath(entry.id)}>{entry.title}</NextLink>
                            </Link>
                            <Text size="2" color="gray">
                              (
                              {entry.property_unit_id
                                ? (unitNames.get(entry.property_unit_id) ?? "One unit")
                                : "Whole property"}
                              )
                            </Text>
                          </Flex>
                          {canDelete(role) ? (
                            <form action={deleteKbAction.bind(null, entry.id)}>
                              <Button type="submit" size="1" color="red" variant="soft">
                                Delete
                              </Button>
                            </form>
                          ) : null}
                        </Flex>
                        {warning ? (
                          <Callout.Root color="amber" role="status" size="1" mt="2">
                            <Callout.Text>{warning}</Callout.Text>
                          </Callout.Root>
                        ) : null}
                      </Card>
                    </li>
                  );
                })}
              </ul>
            </Flex>
          ) : (
            <Text as="p" color="gray" size="2">
              No entries yet.
            </Text>
          )}
          {canCreateKb(role) ? (
            <Button asChild variant="soft" mt="3">
              <NextLink href={newKbPath(property.id)}>Add entry</NextLink>
            </Button>
          ) : null}
        </section>
      </Card>
    </main>
  );
}
