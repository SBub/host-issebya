import { Box, Card, Flex, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import { unitFormValues } from "@/lib/form-values";
import { UNIT_DELETE_CONFIRM_TEXT, loadMemberships, loadUnitForEdit } from "@/lib/host-content";
import {
  loadIcalFeeds,
  loadPropertyTimezone,
  loadUpcomingBlockedDates,
  localToday,
} from "@/lib/ical-feeds";
import { icalExportUrl, loadIcalExportToken } from "@/lib/ical-export";
import { webAppUrl } from "@/lib/env";
import { canDelete, roleFor } from "@/lib/permissions";
import { loadPlatformFeeBps } from "@/lib/platform-fee-loader";
import { loadPricePeriods } from "@/lib/price-periods";
import { loadTenantPlan } from "@/lib/profiles";
import { loadUnitPhotos } from "@/lib/unit-photo-loader";
import { UNIT_CREATED_PARAM, propertyPath, unitPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { CaptureOnMount } from "@/app/analytics/capture-on-mount";
import { UnitForm } from "@/app/dashboard/unit-form";
import { deleteUnitAction, updateUnitAction } from "@/app/dashboard/units/actions";
import { DeleteUnitForm } from "@/app/dashboard/units/delete-unit-form";
import { PhotosSection } from "@/app/dashboard/units/[unitId]/photos/photos-section";
import { CalendarsSection } from "@/app/dashboard/units/[unitId]/calendars/calendars-section";
import { SeasonalPricesSection } from "@/app/dashboard/units/[unitId]/prices/seasonal-prices-section";
import { PageHeader } from "@/app/page-header";

export default async function UnitPage({
  params,
  searchParams,
}: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { unitId } = await params;
  if (!isUuid(unitId)) {
    notFound();
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(unitPath(unitId))}`);
  }

  const unit = await loadUnitForEdit(supabase, unitId);
  if (!unit) {
    notFound();
  }
  const role = roleFor(await loadMemberships(supabase, user.id), unit.tenant_id);
  if (!role) {
    notFound();
  }
  const timeZone = await loadPropertyTimezone(supabase, unit.property_id);
  const photos = await loadUnitPhotos(supabase, unit.id);
  const periods = await loadPricePeriods(supabase, unit.id);
  const feeBps = await loadPlatformFeeBps(supabase);
  const plan = await loadTenantPlan(supabase, unit.tenant_id);
  const feeds = await loadIcalFeeds(supabase, unit.id);
  const blocked = await loadUpcomingBlockedDates(
    supabase,
    unit.id,
    localToday(timeZone, new Date()),
    feeds,
  );
  const exportToken = await loadIcalExportToken(supabase, unit.id);
  if (!exportToken) {
    notFound();
  }

  const justCreated = (await searchParams)[UNIT_CREATED_PARAM] === "1";

  return (
    <main>
      {justCreated ? <CaptureOnMount event="unit_created" clearParam={UNIT_CREATED_PARAM} /> : null}
      <Box mb="3">
        <Link asChild size="2">
          <NextLink href={propertyPath(unit.property_id)}>Back to the property</NextLink>
        </Link>
      </Box>
      <PageHeader title={unit.name} />
      <Box mb="4">
        <Link asChild size="2">
          <NextLink href={`/stay/${unit.id}`}>Public page</NextLink>
        </Link>
      </Box>
      <Card size="3" mb="5">
        <UnitForm
          action={updateUnitAction.bind(null, unit.id)}
          initial={unitFormValues(unit)}
          initialUpdatedAt={unit.updated_at}
          submitLabel="Save unit"
          feeBps={feeBps}
          plan={plan}
        />
      </Card>
      <PhotosSection unit={unit} photos={photos} />
      <SeasonalPricesSection
        unitId={unit.id}
        currency={unit.currency}
        periods={periods}
        feeBps={feeBps}
      />
      <CalendarsSection
        unitId={unit.id}
        feeds={feeds}
        blocked={blocked}
        timeZone={timeZone}
        exportUrl={icalExportUrl(webAppUrl(), exportToken)}
      />
      {canDelete(role) ? (
        <Card size="2" mt="5">
          <Flex justify="between" align="center" gap="3" wrap="wrap">
            <Flex direction="column" gap="1">
              <Text weight="medium">Delete this unit</Text>
              <Text size="2" color="gray">
                It disappears from the site together with its knowledge base entries.
              </Text>
            </Flex>
            <DeleteUnitForm
              action={deleteUnitAction.bind(null, unit.id)}
              confirmText={UNIT_DELETE_CONFIRM_TEXT}
            />
          </Flex>
        </Card>
      ) : null}
    </main>
  );
}
