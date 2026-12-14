import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { UNIT_DELETE_CONFIRM_TEXT } from "@/lib/host-content";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/app/dashboard/units/actions", () => ({
  updateUnitAction: vi.fn(),
  deleteUnitAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { default: UnitPage } = await import("@/app/dashboard/units/[unitId]/page");

async function render(role: "owner" | "staff", unitId = UNIT_ID): Promise<string> {
  state.client = fakeSupabase((call) => {
    if (call.table === "tenant_member") return ok([{ tenant_id: TENANT_ID, role }]);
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
  return renderToStaticMarkup(await UnitPage({ params: Promise.resolve({ unitId }) }));
}

describe("/dashboard/units/[unitId]", () => {
  it("shows the owner the form, the confirmation text and the delete button", async () => {
    const html = await render("owner");
    expect(html).toContain('value="Sea View"');
    expect(html).toContain('value="120.50"');
    expect(html).toContain('value="15:00"');
    expect(html).toContain('value="2026-12-14T10:11:12.123456+00:00"');
    expect(UNIT_DELETE_CONFIRM_TEXT).toBe(
      "Guests will no longer be able to message about this unit.",
    );
    expect(html).toContain(UNIT_DELETE_CONFIRM_TEXT);
    expect(html).toContain("Yes, delete this unit");
  });

  it("shows staff the form but no delete", async () => {
    const html = await render("staff");
    expect(html).toContain("Save unit");
    expect(html).not.toContain(UNIT_DELETE_CONFIRM_TEXT);
    expect(html).not.toContain("Yes, delete this unit");
  });

  it("is a 404 for an invalid id", async () => {
    await expect(render("owner", "nope")).rejects.toThrow("NOT_FOUND");
  });
});
