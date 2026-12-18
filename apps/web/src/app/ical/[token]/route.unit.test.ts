import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const TOKEN = "ab12".repeat(12);

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));

const { GET } = await import("@/app/ical/[token]/route");

function use(handler: FakeHandler): FakeCall[] {
  const fake = fakeSupabase(handler, null);
  state.client = fake.client;
  return fake.calls;
}

function get(token: string, userAgent?: string) {
  const headers: Record<string, string> = userAgent ? { "user-agent": userAgent } : {};
  return GET(new Request(`http://localhost:3011/ical/${token}`, { headers }), {
    params: Promise.resolve({ token }),
  });
}

describe("/ical/[token]", () => {
  let logged: () => string;

  beforeEach(() => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    logged = () =>
      [...info.mock.calls, ...error.mock.calls, ...log.mock.calls].flat().map(String).join(" ");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is a 404 with an empty body for an unknown token", async () => {
    const calls = use(() => ok([]));
    const response = await get(`${TOKEN}.ics`);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(calls).toEqual([
      {
        table: "rpc:ical_export",
        op: "select",
        payload: { token: TOKEN, record_fetch: true },
        filters: [],
      },
    ]);
    expect(logged()).not.toContain(TOKEN);
  });

  it("is a 404 for a malformed token without calling the database", async () => {
    const calls = use(() => ok([]));
    const response = await get(TOKEN);
    expect(response.status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(logged()).not.toContain(TOKEN);
  });

  it("serves a calendar for a known token", async () => {
    use(() =>
      ok([
        {
          unit_name: "Sea View Apartment",
          bookings: [
            {
              booking_id: "5eed0000-0000-4000-8000-000000000041",
              start_date: "2027-01-10",
              end_date: "2027-01-13",
              updated_at: "2026-12-18T00:00:00+00:00",
            },
          ],
        },
      ]),
    );
    const response = await get(`${TOKEN}.ics`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).toContain("BEGIN:VEVENT");
    expect(body).toContain("UID:booking-5eed0000-0000-4000-8000-000000000041@host-issebya");
    expect(logged()).not.toContain(TOKEN);
  });

  it("does not stamp the fetch of our own sync agent", async () => {
    const calls = use(() => ok([{ unit_name: "Sea View Apartment", bookings: [] }]));
    const response = await get(`${TOKEN}.ics`, "host-issebya-ical-sync");
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.payload)).toEqual([{ token: TOKEN, record_fetch: false }]);
  });

  it.each([["Airbnb/1.0"], [undefined]])(
    "stamps the fetch of any other client (User-Agent %s)",
    async (userAgent) => {
      const calls = use(() => ok([{ unit_name: "Sea View Apartment", bookings: [] }]));
      const response = await get(`${TOKEN}.ics`, userAgent);
      expect(response.status).toBe(200);
      expect(calls.map((call) => call.payload)).toEqual([{ token: TOKEN, record_fetch: true }]);
    },
  );

  it("is a 503 on a database error and never logs the token or the error message", async () => {
    use(() => ({ data: null, error: { message: `bad token ${TOKEN}` } }));
    const response = await get(`${TOKEN}.ics`);
    expect(response.status).toBe(503);
    expect(logged()).not.toContain(TOKEN);
  });
});
