import { describe, expect, it } from "vitest";
import {
  bookingStatusText,
  guestNamesById,
  loadHostBookings,
  parseGuestTrips,
  parseHostBookings,
  withGuestNames,
} from "@/lib/booking-lists";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

const A = "00000000-0000-0000-000b-0000000000a1";
const B = "00000000-0000-0000-000b-0000000000a2";

function hostRow(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    status: "confirmed",
    start_date: "2027-01-05",
    end_date: "2027-01-07",
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    property_unit: { name: "Unit A" },
    ...patch,
  };
}

function tripRow(patch: Record<string, unknown> = {}) {
  return {
    booking_id: A,
    unit_name: "Unit A",
    status: "hold",
    start_date: "2027-01-05",
    end_date: "2027-01-07",
    nights: 2,
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    hold_expires_at: null,
    payment_status: null,
    created_at: "2026-12-18T10:00:00Z",
    ...patch,
  };
}

describe("bookingStatusText", () => {
  it("names every status in plain words", () => {
    expect(bookingStatusText("hold")).toBe("Waiting for payment");
    expect(bookingStatusText("confirmed")).toBe("Confirmed");
    expect(bookingStatusText("expired")).toBe("Expired");
    expect(bookingStatusText("cancelled")).toBe("Cancelled");
  });
});

describe("parseHostBookings", () => {
  it("keeps well-formed rows with the unit name and drops malformed ones", () => {
    const rows = parseHostBookings([
      hostRow(A),
      hostRow(B, { total_cents: "40002" }),
      hostRow(B, { property_unit: null }),
      null,
    ]);
    expect(rows).toEqual([
      {
        id: A,
        status: "confirmed",
        start_date: "2027-01-05",
        end_date: "2027-01-07",
        guests_count: 2,
        total_cents: 40002,
        currency: "EUR",
        unit_name: "Unit A",
        guest_name: "Guest",
      },
    ]);
    expect(parseHostBookings(null)).toEqual([]);
  });

  it("merges guest names by booking id, Guest for a missing name", () => {
    const rows = parseHostBookings([hostRow(A), hostRow(B)]);
    const names = guestNamesById([
      { booking_id: A, guest_name: "Ana" },
      { booking_id: B, guest_name: null },
    ]);
    expect(withGuestNames(rows, names).map((row) => [row.id, row.guest_name])).toEqual([
      [A, "Ana"],
      [B, "Guest"],
    ]);
  });
});

describe("parseGuestTrips", () => {
  it("keeps well-formed rows and drops malformed ones", () => {
    expect(
      parseGuestTrips([tripRow(), tripRow({ unit_name: null }), tripRow({ nights: "2" })]),
    ).toEqual([tripRow()]);
    expect(parseGuestTrips(undefined)).toEqual([]);
  });
});

describe("loadHostBookings", () => {
  it("asks for the names of the loaded bookings only", async () => {
    const fake = fakeSupabase((call) => {
      if (call.table === "booking") return ok([hostRow(A)]);
      if (call.table === "rpc:booking_guest_names") {
        return ok([{ booking_id: A, guest_name: "Ana" }]);
      }
      throw new Error(`unexpected ${call.table}`);
    });
    const result = await loadHostBookings(fake.client);
    expect(result).toEqual({ rows: [expect.objectContaining({ id: A, guest_name: "Ana" })] });
    expect(fake.calls[1]?.payload).toEqual({ booking_ids: [A] });
  });

  it("does not call booking_guest_names without bookings", async () => {
    const fake = fakeSupabase(() => ok([]));
    await expect(loadHostBookings(fake.client)).resolves.toEqual({ rows: [] });
    expect(fake.calls.map((call) => call.table)).toEqual(["booking"]);
  });

  it("returns a failed load instead of throwing", async () => {
    const fake = fakeSupabase(() => ({ data: null, error: { message: "boom" } }));
    await expect(loadHostBookings(fake.client)).resolves.toMatchObject({
      failed: { error: { message: "boom" } },
    });
  });
});
