import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { unitFormValues } from "@/lib/form-values";
import { UNIT_DELETE_CONFIRM_TEXT, loadMemberships, loadUnitForEdit } from "@/lib/host-content";
import {
  loadIcalFeeds,
  loadPropertyTimezone,
  loadUpcomingBlockedDates,
  localToday,
} from "@/lib/ical-feeds";
import { canDelete, roleFor } from "@/lib/permissions";
import { loadPricePeriods } from "@/lib/price-periods";
import { propertyPath, unitPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { UnitForm } from "@/app/dashboard/unit-form";
import { deleteUnitAction, updateUnitAction } from "@/app/dashboard/units/actions";
import { CalendarsSection } from "@/app/dashboard/units/[unitId]/calendars/calendars-section";
import { SeasonalPricesSection } from "@/app/dashboard/units/[unitId]/prices/seasonal-prices-section";

export default async function UnitPage({ params }: { params: Promise<{ unitId: string }> }) {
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
  const periods = await loadPricePeriods(supabase, unit.id);
  const feeds = await loadIcalFeeds(supabase, unit.id);
  const blocked = await loadUpcomingBlockedDates(
    supabase,
    unit.id,
    localToday(timeZone, new Date()),
    feeds,
  );

  return (
    <main>
      <p>
        <Link href={propertyPath(unit.property_id)}>Back to the property</Link>
      </p>
      <h1>{unit.name}</h1>
      <p>
        <Link href={`/stay/${unit.id}`}>Public page</Link>
      </p>
      <UnitForm
        action={updateUnitAction.bind(null, unit.id)}
        initial={unitFormValues(unit)}
        initialUpdatedAt={unit.updated_at}
        submitLabel="Save unit"
      />
      <SeasonalPricesSection unitId={unit.id} currency={unit.currency} periods={periods} />
      <CalendarsSection unitId={unit.id} feeds={feeds} blocked={blocked} timeZone={timeZone} />
      {canDelete(role) ? (
        <details>
          <summary>Delete unit</summary>
          <p>{UNIT_DELETE_CONFIRM_TEXT}</p>
          <p>Its knowledge base entries are deleted too.</p>
          <form action={deleteUnitAction.bind(null, unit.id)}>
            <button type="submit">Yes, delete this unit</button>
          </form>
        </details>
      ) : null}
    </main>
  );
}
