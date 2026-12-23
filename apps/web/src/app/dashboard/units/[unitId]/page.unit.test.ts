import { Theme } from "@radix-ui/themes";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { UNIT_DELETE_CONFIRM_TEXT } from "@/lib/host-content";
import { ICAL_FEED_DEGRADED_TEXT } from "@/lib/ical-feeds";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

const state = vi.hoisted(() => ({ client: null as unknown }));

const captured = vi.hoisted(() => [] as unknown[]);
vi.mock("@/app/analytics/capture-on-mount", () => ({
  CaptureOnMount: (props: unknown) => {
    captured.push(props);
    return null;
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/app/dashboard/units/actions", () => ({
  updateUnitAction: vi.fn(),
  deleteUnitAction: vi.fn(),
}));
vi.mock("@/app/dashboard/units/[unitId]/calendars/actions", () => ({
  addIcalFeedAction: vi.fn(),
  removeIcalFeedAction: vi.fn(),
  rotateIcalExportTokenAction: vi.fn(),
  syncIcalFeedNowAction: vi.fn(),
}));
vi.mock("@/app/dashboard/units/[unitId]/prices/actions", () => ({
  addPricePeriodAction: vi.fn(),
  updatePricePeriodAction: vi.fn(),
  removePricePeriodAction: vi.fn(),
}));
vi.mock("@/app/dashboard/units/[unitId]/photos/actions", () => ({
  addUnitPhotoAction: vi.fn(),
  moveUnitPhotoAction: vi.fn(),
  updateUnitPhotoAltAction: vi.fn(),
  deleteUnitPhotoAction: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { default: UnitPage } = await import("@/app/dashboard/units/[unitId]/page");

const EXPORT_TOKEN = "ab12".repeat(12);

const FEED_ID = "00000000-0000-0000-0009-00000000000a";

const feedRows = [
  {
    id: FEED_ID,
    source: "airbnb",
    url: "https://www.airbnb.com/calendar/ical/123.ics?s=secret-token",
    last_synced_at: "2026-12-16T10:15:00+00:00",
    last_success_at: "2026-12-15T10:15:00+00:00",
    last_error: "The calendar answered with HTTP 500.",
    consecutive_failures: 3,
    degraded_since: null,
  },
];
const blockedRows = [{ ical_feed_id: FEED_ID, start_date: "2026-12-20", end_date: "2026-12-23" }];

const periodRows = [
  {
    id: "00000000-0000-0000-000b-00000000000a",
    name: "Summer",
    start_date: "2030-07-01",
    end_date: "2030-08-01",
    nightly_price_cents: 14000,
    updated_at: "2026-12-16T10:00:00.123456+00:00",
  },
];

async function render(
  role: "owner" | "staff",
  unitId = UNIT_ID,
  calendars: { feeds: unknown[]; blocked: unknown[] } = { feeds: feedRows, blocked: blockedRows },
  periods: unknown[] = periodRows,
  photos: unknown[] = [],
  query: Record<string, string> = {},
): Promise<string> {
  state.client = fakeSupabase((call) => {
    if (call.table === "rpc:platform_fee_bps") return ok(1000);
    if (call.table === "unit_photo") return ok(photos);
    if (call.table === "property") return ok({ timezone: "Europe/Lisbon" });
    if (call.table === "ical_feed") return ok(calendars.feeds);
    if (call.table === "blocked_date") return ok(calendars.blocked);
    if (call.table === "price_period") return ok(periods);
    if (call.table === "tenant") return ok({ plan: "free" });
    if (call.table === "tenant_member") return ok([{ tenant_id: TENANT_ID, role }]);
    if (call.table === "property_unit" && call.columns === "ical_export_token") {
      return ok({ ical_export_token: EXPORT_TOKEN });
    }
    if (call.table === "property_unit") {
      return ok({
        id: UNIT_ID,
        tenant_id: TENANT_ID,
        property_id: "00000000-0000-0000-0001-00000000000a",
        name: "Sea View",
        type: "apartment",
        description: "Bright",
        max_guests: 4,
        nightly_price_cents: 12050,
        currency: "EUR",
        check_in_time: "15:00:00",
        check_out_time: null,
        amenities: ["Wi-Fi"],
        house_rules: null,
        chat_enabled: true,
        updated_at: "2026-12-14T10:11:12.123456+00:00",
      });
    }
    throw new Error(`unexpected table ${call.table}`);
  }).client;
  return renderToStaticMarkup(
    createElement(
      Theme,
      null,
      await UnitPage({ params: Promise.resolve({ unitId }), searchParams: Promise.resolve(query) }),
    ),
  );
}

describe("/dashboard/units/[unitId]", () => {
  it("counts a create only on the exact parameter of the create redirect", async () => {
    captured.length = 0;
    const none = { feeds: [], blocked: [] };
    await render("owner", UNIT_ID, none, [], []);
    await render("owner", UNIT_ID, none, [], [], { created: "yes" });
    expect(captured).toEqual([]);
    await render("owner", UNIT_ID, none, [], [], { created: "1" });
    expect(captured).toEqual([{ event: "unit_created", clearParam: "created" }]);
  });

  it("shows the owner the form, the confirmation text and the delete button", async () => {
    const html = await render("owner");
    expect(html).toContain('value="Sea View"');
    expect(html).toContain('value="120.50"');
    expect(html).toContain('value="15:00"');
    expect(html).toContain('value="2026-12-14T10:11:12.123456+00:00"');
    expect(UNIT_DELETE_CONFIRM_TEXT).toBe(
      "Guests will no longer be able to message about this unit.",
    );
    // The payout line at the loaded rate.
    expect(html).toContain("Guests see €120.50 per night · You receive €108.45 per night");
    // The confirmation text and the final button live in the dialog, rendered on click.
    expect(html).toContain("Delete this unit");
    expect(html).toContain(">Delete unit<");
  });

  it("shows staff the form but no delete", async () => {
    const html = await render("staff");
    expect(html).toContain("Save unit");
    expect(html).not.toContain(">Delete unit<");
    expect(html).not.toContain("Yes, delete this unit");
  });

  it("shows the calendars with host, last sync, last error and blocked ranges, never the URL path", async () => {
    for (const role of ["owner", "staff"] as const) {
      const html = await render(role);
      expect(html).toContain("Calendars");
      expect(html).toContain("Link calendar");
      expect(html).toContain("Airbnb");
      expect(html).toContain("www.airbnb.com");
      expect(html).not.toContain("secret-token");
      expect(html).not.toContain("/calendar/ical");
      expect(html).toContain("Last synced: 16 Dec 2026, 10:15");
      expect(html).toContain("Last error: The calendar answered with HTTP 500.");
      expect(html).toContain("Sync now");
      expect(html).toContain("Remove");
      expect(html).toContain("Blocked dates (next 90 days)");
      expect(html).toContain("2026-12-20 to 2026-12-23 (checkout), Airbnb");
    }
  });

  it("tells the host that guests see a degraded feed's dates as unconfirmed", async () => {
    expect(await render("owner")).not.toContain(ICAL_FEED_DEGRADED_TEXT);
    const html = await render("owner", UNIT_ID, {
      feeds: [
        {
          ...feedRows[0],
          last_error: "Some events in this calendar could not be read.",
          consecutive_failures: 0,
          degraded_since: "2026-12-15T10:15:00+00:00",
        },
      ],
      blocked: blockedRows,
    });
    expect(html).toContain("Last error: Some events in this calendar could not be read.");
    expect(html).toContain(ICAL_FEED_DEGRADED_TEXT);
    expect(html.indexOf(ICAL_FEED_DEGRADED_TEXT)).toBeGreaterThan(html.indexOf("Last error:"));
  });

  it("says when no calendar is linked and nothing is blocked", async () => {
    const html = await render("owner", UNIT_ID, { feeds: [], blocked: [] });
    expect(html).toContain("No calendar linked yet.");
    expect(html).toContain("No blocked dates in the next 90 days.");
  });

  it("shows the seasonal prices with dates, price and the edit version", async () => {
    for (const role of ["owner", "staff"] as const) {
      const html = await render(role);
      expect(html).toContain("Seasonal prices");
      expect(html).toContain("Add seasonal price");
      expect(html).toContain("1 Jul 2030 to 1 Aug 2030 (end not included)");
      expect(html).toContain("€140.00 per night");
      expect(html).toContain('value="2026-12-16T10:00:00.123456+00:00"');
      expect(html).toContain('value="140.00"');
    }
  });

  it("says when there is no seasonal price", async () => {
    const html = await render("owner", UNIT_ID, { feeds: [], blocked: [] }, []);
    expect(html).toContain("No seasonal prices yet.");
  });

  it("shows members the export link and no way to make a new one", async () => {
    vi.stubEnv("WEB_APP_URL", "https://app.test/");
    try {
      for (const role of ["owner", "staff"] as const) {
        const html = await render(role);
        expect(html).toContain("Export link for other platforms");
        expect(html).toContain(`value="https://app.test/ical/${EXPORT_TOKEN}.ics"`);
        expect(html).toContain("Copy");
        expect(html).not.toContain("Make a new link");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows a relative export link when WEB_APP_URL is unset", async () => {
    vi.stubEnv("WEB_APP_URL", "");
    try {
      expect(await render("owner")).toContain(`value="/ical/${EXPORT_TOKEN}.ics"`);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows the Photos card with the uploader and no photos yet", async () => {
    const html = await render("staff");
    expect(html).toContain('id="unit-photos-heading"');
    expect(html).toContain("The first photo is the cover.");
    expect(html).toContain("Upload photos");
    expect(html).toContain("No photos yet.");
    expect(html.indexOf("unit-photos-heading")).toBeLessThan(html.indexOf("Seasonal prices"));
  });

  it("shows the photos in order with the cover first", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abc.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    try {
      const path = (n: number) =>
        `${TENANT_ID}/${UNIT_ID}/00000000-0000-0000-00f0-00000000000${n}.jpg`;
      const html = await render("owner", UNIT_ID, undefined, undefined, [
        {
          id: "00000000-0000-0000-00f0-000000000001",
          storage_path: path(1),
          position: 0,
          alt_text: "Terrace",
        },
        {
          id: "00000000-0000-0000-00f0-000000000002",
          storage_path: path(2),
          position: 3,
          alt_text: null,
        },
      ]);
      expect(html).toContain('alt="Terrace"');
      expect(html).toContain('alt="Photo 2"');
      expect(html).toContain("Cover");
      expect(html.indexOf('alt="Terrace"')).toBeLessThan(html.indexOf('alt="Photo 2"'));
      expect(html).toContain(
        encodeURIComponent(
          `https://abc.supabase.co/storage/v1/object/public/unit-photos/${path(1)}`,
        ),
      );
      expect(html).not.toContain("No photos yet.");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is a 404 for an invalid id", async () => {
    await expect(render("owner", "nope")).rejects.toThrow("NOT_FOUND");
  });
});
