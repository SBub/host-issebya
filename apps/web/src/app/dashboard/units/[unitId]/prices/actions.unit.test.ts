import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { CONFLICT_TEXT, NOT_FOUND_TEXT, STALE_FORM_TEXT } from "@/lib/optimistic-update";
import { OVERLAP_FALLBACK_TEXT, PRICE_PERIOD_ADDED_TEXT } from "@/lib/price-periods";
import {
  fakeSupabase,
  ok,
  type FakeCall,
  type FakeHandler,
  type FakeResult,
} from "@/testing/fake-supabase";

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const FORGED = "00000000-0000-0000-0000-00000000000b";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const PERIOD_ID = "00000000-0000-0000-000b-00000000000a";
const LOADED = "2026-12-16T10:00:00.123456+00:00";
const SAVED = "2026-12-16T10:05:00.654321+00:00";

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { addPricePeriodAction, removePricePeriodAction, updatePricePeriodAction } =
  await import("@/app/dashboard/units/[unitId]/prices/actions");

function use(handler: FakeHandler): FakeCall[] {
  const fake = fakeSupabase(handler);
  state.client = fake.client;
  return fake.calls;
}

function periodForm(extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set("name", "Peak");
  data.set("start_date", "2030-07-15");
  data.set("end_date", "2030-07-20");
  data.set("nightly_price", "180");
  for (const [key, value] of Object.entries(extra)) {
    data.set(key, value);
  }
  return data;
}

const OVERLAP: FakeResult = {
  data: null,
  error: {
    code: "23P01",
    message: 'conflicting key value violates exclusion constraint "price_period_no_overlap"',
  },
};

const unitRow: FakeHandler = (call) => {
  if (call.table === "property_unit") return ok({ id: UNIT_ID, tenant_id: TENANT_ID });
  return ok(null);
};

// The insert or update is refused with 23P01; the lookup that follows finds `name`.
function overlapping(name: string | null): FakeHandler {
  return (call) => {
    if (call.table !== "price_period") return unitRow(call);
    if (call.op === "insert" || call.op === "update") return OVERLAP;
    return ok(name === null ? null : { name });
  };
}

describe("seasonal price actions", () => {
  beforeEach(() => {
    state.client = null;
  });

  it("adds a period with tenant_id from the unit row, never from the form", async () => {
    const calls = use(unitRow);
    const result = await addPricePeriodAction(
      UNIT_ID,
      INITIAL_FORM_STATE,
      periodForm({ tenant_id: FORGED, property_unit_id: FORGED }),
    );
    expect(result).toMatchObject({ status: "saved", message: PRICE_PERIOD_ADDED_TEXT });
    expect(calls.find((call) => call.op === "insert")?.payload).toEqual({
      tenant_id: TENANT_ID,
      property_unit_id: UNIT_ID,
      name: "Peak",
      start_date: "2030-07-15",
      end_date: "2030-07-20",
      nightly_price_cents: 18000,
    });
  });

  it("names the overlapping period from the 23P01 refusal, without a pre-check", async () => {
    const calls = use(overlapping("Summer"));
    const result = await addPricePeriodAction(UNIT_ID, INITIAL_FORM_STATE, periodForm());
    expect(result).toMatchObject({
      status: "error",
      message: "These dates overlap Summer.",
      values: { name: "Peak", start_date: "2030-07-15", end_date: "2030-07-20" },
    });
    const periodCalls = calls.filter((call) => call.table === "price_period");
    expect(periodCalls.map((call) => call.op)).toEqual(["insert", "select"]);
    expect(periodCalls[1].filters).toEqual([
      ["property_unit_id", UNIT_ID],
      ["start_date lt", "2030-07-20"],
      ["end_date gt", "2030-07-15"],
    ]);
  });

  it("falls back to a generic overlap text when the lookup finds nothing", async () => {
    use(overlapping(null));
    const result = await addPricePeriodAction(UNIT_ID, INITIAL_FORM_STATE, periodForm());
    expect(result).toMatchObject({ status: "error", message: OVERLAP_FALLBACK_TEXT });
  });

  it("is not found when the unit is not readable", async () => {
    const calls = use(() => ok(null));
    const result = await addPricePeriodAction(UNIT_ID, INITIAL_FORM_STATE, periodForm());
    expect(result).toMatchObject({ status: "not_found", message: NOT_FOUND_TEXT });
    expect(calls.some((call) => call.table === "price_period")).toBe(false);
  });

  it("saves an edit with the loaded version and returns the new one", async () => {
    const calls = use(() =>
      ok([
        {
          id: PERIOD_ID,
          name: "Peak",
          start_date: "2030-07-15",
          end_date: "2030-07-20",
          nightly_price_cents: 18000,
          updated_at: SAVED,
        },
      ]),
    );
    const result = await updatePricePeriodAction(
      UNIT_ID,
      PERIOD_ID,
      INITIAL_FORM_STATE,
      periodForm({ loaded_updated_at: LOADED }),
    );
    expect(result).toMatchObject({ status: "saved", updatedAt: SAVED });
    expect(calls[0]).toMatchObject({
      table: "price_period",
      op: "update",
      filters: [
        ["id", PERIOD_ID],
        ["updated_at", LOADED],
        ["property_unit_id", UNIT_ID],
      ],
    });
  });

  it("is not found when the period belongs to another unit", async () => {
    const calls = use((call) => (call.op === "update" ? ok([]) : ok(null)));
    const result = await updatePricePeriodAction(
      UNIT_ID,
      PERIOD_ID,
      INITIAL_FORM_STATE,
      periodForm({ loaded_updated_at: LOADED }),
    );
    expect(result).toMatchObject({ status: "not_found", message: NOT_FOUND_TEXT });
    const [update, reread] = calls.filter((call) => call.table === "price_period");
    expect(update.filters).toContainEqual(["property_unit_id", UNIT_ID]);
    expect(reread.op).toBe("select");
    expect(reread.filters).toEqual([
      ["id", PERIOD_ID],
      ["property_unit_id", UNIT_ID],
    ]);
  });

  it("names the other period on an edit overlap, excluding the edited one", async () => {
    const calls = use(overlapping("Summer"));
    const result = await updatePricePeriodAction(
      UNIT_ID,
      PERIOD_ID,
      INITIAL_FORM_STATE,
      periodForm({ loaded_updated_at: LOADED }),
    );
    expect(result).toMatchObject({
      status: "error",
      message: "These dates overlap Summer.",
      updatedAt: LOADED,
    });
    const lookup = calls.filter((call) => call.table === "price_period")[1];
    expect(lookup.op).toBe("select");
    expect(lookup.filters).toContainEqual(["id neq", PERIOD_ID]);
  });

  it("reports a stale edit as a conflict and keeps the loaded version", async () => {
    use((call) => (call.op === "update" ? ok([]) : ok({ id: PERIOD_ID })));
    const result = await updatePricePeriodAction(
      UNIT_ID,
      PERIOD_ID,
      INITIAL_FORM_STATE,
      periodForm({ loaded_updated_at: LOADED }),
    );
    expect(result).toMatchObject({
      status: "conflict",
      message: CONFLICT_TEXT,
      updatedAt: LOADED,
      values: { name: "Peak" },
    });
  });

  it("refuses a form without loaded_updated_at before any query", async () => {
    const calls = use(() => ok([]));
    const result = await updatePricePeriodAction(
      UNIT_ID,
      PERIOD_ID,
      INITIAL_FORM_STATE,
      periodForm(),
    );
    expect(result).toMatchObject({ status: "error", message: STALE_FORM_TEXT });
    expect(calls).toHaveLength(0);
  });

  it("is not found when the edited period was deleted", async () => {
    use((call) => (call.op === "update" ? ok([]) : ok(null)));
    const result = await updatePricePeriodAction(
      UNIT_ID,
      PERIOD_ID,
      INITIAL_FORM_STATE,
      periodForm({ loaded_updated_at: LOADED }),
    );
    expect(result).toMatchObject({ status: "not_found", message: NOT_FOUND_TEXT });
  });

  it("removes a period of the unit, not found when nothing was deleted", async () => {
    const calls = use(() => ok([{ id: PERIOD_ID }]));
    await expect(removePricePeriodAction(UNIT_ID, PERIOD_ID)).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({
      table: "price_period",
      op: "delete",
      filters: [
        ["id", PERIOD_ID],
        ["property_unit_id", UNIT_ID],
      ],
    });
    use(() => ok([]));
    await expect(removePricePeriodAction(UNIT_ID, PERIOD_ID)).rejects.toThrow("NOT_FOUND");
  });

  it("refuses invalid ids before any query", async () => {
    const calls = use(() => ok([]));
    await expect(addPricePeriodAction("nope", INITIAL_FORM_STATE, periodForm())).rejects.toThrow(
      "NOT_FOUND",
    );
    await expect(
      updatePricePeriodAction(UNIT_ID, "nope", INITIAL_FORM_STATE, periodForm()),
    ).rejects.toThrow("NOT_FOUND");
    await expect(removePricePeriodAction("nope", PERIOD_ID)).rejects.toThrow("NOT_FOUND");
    expect(calls).toHaveLength(0);
  });
});
