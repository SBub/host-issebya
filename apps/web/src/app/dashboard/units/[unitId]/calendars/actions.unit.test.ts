import { beforeEach, describe, expect, it, vi } from "vitest";
import { DUPLICATE_ICAL_FEED_TEXT } from "@/lib/db-errors";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { ICAL_FEED_LINKED_TEXT, ICAL_URL_TEXT } from "@/lib/ical-feeds";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const FORGED = "00000000-0000-0000-0000-00000000000b";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const FEED_ID = "00000000-0000-0000-0009-00000000000a";

const state = vi.hoisted(() => ({ client: null as unknown, sent: [] as unknown[] }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/ical-events", () => ({
  notifyIcalSync: vi.fn(async (request: unknown) => {
    state.sent.push(request);
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const {
  addIcalFeedAction,
  removeIcalFeedAction,
  rotateIcalExportTokenAction,
  syncIcalFeedNowAction,
} = await import("@/app/dashboard/units/[unitId]/calendars/actions");

function use(handler: FakeHandler): FakeCall[] {
  const fake = fakeSupabase(handler);
  state.client = fake.client;
  return fake.calls;
}

function feedForm(url: string, extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set("source", "airbnb");
  data.set("url", url);
  for (const [key, value] of Object.entries(extra)) {
    data.set(key, value);
  }
  return data;
}

const unitRow: FakeHandler = (call) => {
  if (call.table === "property_unit") return ok({ id: UNIT_ID, tenant_id: TENANT_ID });
  return ok(null);
};

describe("calendar actions", () => {
  beforeEach(() => {
    state.client = null;
    state.sent = [];
  });

  it("links a calendar with tenant_id from the unit row", async () => {
    const calls = use(unitRow);
    const result = await addIcalFeedAction(
      UNIT_ID,
      INITIAL_FORM_STATE,
      feedForm("https://www.airbnb.com/calendar/ical/1.ics?s=x", { tenant_id: FORGED }),
    );
    expect(result).toMatchObject({ status: "saved", message: ICAL_FEED_LINKED_TEXT });
    expect(calls.find((call) => call.op === "insert")?.payload).toMatchObject({
      tenant_id: TENANT_ID,
      property_unit_id: UNIT_ID,
    });
  });

  it("reports a duplicate from the UNIQUE violation, without a pre-check", async () => {
    const calls = use((call) => {
      if (call.table === "ical_feed") {
        return {
          data: null,
          error: {
            code: "23505",
            message:
              'duplicate key value violates unique constraint "ical_feed_property_unit_id_url_key"',
          },
        };
      }
      return unitRow(call);
    });
    const result = await addIcalFeedAction(
      UNIT_ID,
      INITIAL_FORM_STATE,
      feedForm("https://www.airbnb.com/calendar/ical/1.ics"),
    );
    expect(result).toMatchObject({ status: "error", message: DUPLICATE_ICAL_FEED_TEXT });
    expect(calls.filter((call) => call.table === "ical_feed").map((call) => call.op)).toEqual([
      "insert",
    ]);
  });

  it("refuses an http link before any query", async () => {
    const calls = use(unitRow);
    const result = await addIcalFeedAction(
      UNIT_ID,
      INITIAL_FORM_STATE,
      feedForm("http://www.airbnb.com/calendar/ical/1.ics"),
    );
    expect(result).toMatchObject({ status: "error", message: ICAL_URL_TEXT });
    expect(calls).toHaveLength(0);
  });

  it("sends one sync event with the slot from the RPC, the same id on a second press", async () => {
    const calls = use(() =>
      ok([{ source: "airbnb", slot: "20261216T101500000000", sync_version: 3 }]),
    );
    await syncIcalFeedNowAction(UNIT_ID, FEED_ID);
    await syncIcalFeedNowAction(UNIT_ID, FEED_ID);
    expect(calls.map((call) => call.table)).toEqual([
      "rpc:request_ical_sync",
      "rpc:request_ical_sync",
    ]);
    expect(state.sent).toEqual([
      { feedId: FEED_ID, source: "airbnb", slot: "20261216T101500000000", syncVersion: 3 },
      { feedId: FEED_ID, source: "airbnb", slot: "20261216T101500000000", syncVersion: 3 },
    ]);
  });

  it("is not found when the RPC returns no row, and sends nothing", async () => {
    use(() => ok([]));
    await expect(syncIcalFeedNowAction(UNIT_ID, FEED_ID)).rejects.toThrow("NOT_FOUND");
    expect(state.sent).toEqual([]);
  });

  it("refuses invalid ids before any query", async () => {
    const calls = use(() => ok([]));
    await expect(syncIcalFeedNowAction(UNIT_ID, "nope")).rejects.toThrow("NOT_FOUND");
    await expect(removeIcalFeedAction("nope", FEED_ID)).rejects.toThrow("NOT_FOUND");
    await expect(
      addIcalFeedAction("nope", INITIAL_FORM_STATE, feedForm("https://a.test/x")),
    ).rejects.toThrow("NOT_FOUND");
    expect(calls).toHaveLength(0);
  });

  it("removes a feed of the unit, not found when nothing was deleted", async () => {
    const calls = use(() => ok([{ id: FEED_ID }]));
    await expect(removeIcalFeedAction(UNIT_ID, FEED_ID)).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({
      table: "ical_feed",
      op: "delete",
      filters: [
        ["id", FEED_ID],
        ["property_unit_id", UNIT_ID],
      ],
    });
    use(() => ok([]));
    await expect(removeIcalFeedAction(UNIT_ID, FEED_ID)).rejects.toThrow("NOT_FOUND");
  });

  describe("rotateIcalExportTokenAction", () => {
    const NEW_TOKEN = "f".repeat(48);

    it("calls the rpc with the unit id and revalidates the unit page", async () => {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      revalidatePath.mockClear();
      const calls = use(() => ok(NEW_TOKEN));
      await expect(rotateIcalExportTokenAction(UNIT_ID)).resolves.toBeUndefined();
      expect(calls).toEqual([
        {
          table: "rpc:rotate_ical_export_token",
          op: "select",
          payload: { unit_id: UNIT_ID },
          filters: [],
        },
      ]);
      expect(revalidatePath).toHaveBeenCalledWith(`/dashboard/units/${UNIT_ID}`);
      const logged = [...info.mock.calls, ...error.mock.calls].flat().join(" ");
      expect(logged).not.toContain(NEW_TOKEN);
      info.mockRestore();
      error.mockRestore();
    });

    it("is a 404 for an invalid id before any query", async () => {
      const calls = use(() => ok(NEW_TOKEN));
      await expect(rotateIcalExportTokenAction("nope")).rejects.toThrow("NOT_FOUND");
      expect(calls).toHaveLength(0);
    });

    it("is a 404 when the database refuses (not a member)", async () => {
      use(() => ({ data: null, error: { code: "42501", message: "not allowed" } }));
      await expect(rotateIcalExportTokenAction(UNIT_ID)).rejects.toThrow("NOT_FOUND");
    });

    it("throws on any other database error", async () => {
      use(() => ({ data: null, error: { code: "XX000", message: "boom" } }));
      await expect(rotateIcalExportTokenAction(UNIT_ID)).rejects.toThrow(
        "Could not make a new export link: boom",
      );
    });
  });
});
