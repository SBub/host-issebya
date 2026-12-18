import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  BOOKING_LINK_INVALID_TEXT,
  NO_CANCELLATION_POLICY_TEXT,
  OWN_HOLD_LINK_TEXT,
  OWN_HOLD_TEXT,
  bookingReasonText,
  formatStayDate,
  parseBookingPage,
  parseStayQuery,
} from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { notifyIcalSync } from "@/lib/ical-events";
import { bookPath, tripPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";
import { payForStay } from "@/app/book/[unitId]/actions";
import { CalendarRecheck } from "@/app/book/[unitId]/calendar-recheck";
import { PayForm } from "@/app/book/[unitId]/pay-form";

type RefreshRow = { feed_id: string; source: string; slot: string; sync_version: number };

// The guest's booking page of a stay (issue #162): the nights and their prices, the total, the
// cancellation policy, then Pay or the reason the stay cannot be booked. Opening it asks for a
// sync of the unit's calendars (at most one per feed per minute), so a stale calendar is usually
// fresh again within a minute. A stay the guest already holds links to its trip page instead
// (issue #197).
export default async function BookPage({
  params,
  searchParams,
}: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!bookingsEnabled()) {
    notFound();
  }
  const { unitId } = await params;
  if (!isUuid(unitId)) {
    notFound();
  }
  const stay = parseStayQuery(await searchParams);
  if (!stay) {
    return (
      <main>
        <p>{BOOKING_LINK_INVALID_TEXT}</p>
      </main>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(bookPath(unitId, stay))}`);
  }

  const guest = await supabase.rpc("ensure_guest", { name: null });
  if (guest.error) {
    return failOnDbError(guest, "Could not create the guest profile");
  }

  // Fire the syncs; a failure here never breaks the page (the scheduler syncs anyway).
  const refresh = await supabase.rpc("request_booking_calendar_refresh", { unit_id: unitId });
  if (refresh.error) {
    console.error("[book] could not request a calendar refresh", {
      code: refresh.error.code ?? "unknown",
    });
  } else {
    await Promise.all(
      ((refresh.data ?? []) as RefreshRow[]).map((row) =>
        notifyIcalSync({
          feedId: row.feed_id,
          source: row.source,
          slot: row.slot,
          syncVersion: row.sync_version,
        }),
      ),
    );
  }

  const result = await supabase.rpc("booking_page", {
    unit_id: unitId,
    check_in: stay.from,
    check_out: stay.to,
    guests: stay.guests,
  });
  if (result.error?.code === "42501") {
    notFound();
  }
  if (result.error) {
    return failOnDbError(result, "Could not load the booking");
  }
  const page = parseBookingPage(result.data);
  if (!page) {
    throw new Error("Could not load the booking: unexpected result");
  }

  const { unit, quote } = page;
  const totalText = quote ? formatPrice(quote.total_cents, quote.currency) : null;

  return (
    <main>
      <h1>{unit.property_name}</h1>
      <p>{unit.name}</p>
      <p>{`Check-in ${formatStayDate(stay.from)}, check-out ${formatStayDate(stay.to)}`}</p>
      <p>{stay.guests === 1 ? "1 guest" : `${stay.guests} guests`}</p>
      {quote ? (
        <section>
          <h2>Price</h2>
          <ul>
            {quote.nightly.map((night) => (
              <li key={night.date}>
                {`${formatStayDate(night.date)}: ${formatPrice(night.price_cents, quote.currency)}${
                  night.period ? ` (${night.period})` : ""
                }`}
              </li>
            ))}
          </ul>
          <p>{`Total ${totalText}`}</p>
        </section>
      ) : null}
      <section>
        <h2>Cancellation policy</h2>
        <p>{unit.cancellation_policy_text ?? NO_CANCELLATION_POLICY_TEXT}</p>
      </section>
      {page.own_hold_id ? (
        <>
          <p>{OWN_HOLD_TEXT}</p>
          <Link href={tripPath(page.own_hold_id)}>{OWN_HOLD_LINK_TEXT}</Link>
        </>
      ) : page.bookable && totalText ? (
        <>
          <p>{`Your dates are held for ${page.hold_minutes} minutes while you pay.`}</p>
          <PayForm
            action={payForStay.bind(null, unit.id)}
            requestId={randomUUID()}
            stay={stay}
            totalText={totalText}
          />
        </>
      ) : (
        <p>{bookingReasonText(page.reason)}</p>
      )}
      {page.reason === "calendar_not_confirmed" ? <CalendarRecheck /> : null}
    </main>
  );
}
