import { Theme } from "@radix-ui/themes";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

const PROPERTY_ID = "00000000-0000-0000-0001-00000000000a";
const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const SECOND_UNIT_ID = "00000000-0000-0000-0002-00000000000b";
const MIXED_BODY = "Sea View: code 5813. Garden Room: code 6047.";
const WARNING_START = "This entry is shown to guests of every unit.";

const state = vi.hoisted(() => ({ client: null as unknown }));

const captured = vi.hoisted(() => [] as unknown[]);
vi.mock("@/app/analytics/capture-on-mount", () => ({
  CaptureOnMount: (props: unknown) => {
    captured.push(props);
    return null;
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/app/dashboard/properties/actions", () => ({ updatePropertyAction: vi.fn() }));
vi.mock("@/app/dashboard/kb/actions", () => ({
  confirmKbAction: vi.fn(),
  deleteKbAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { default: PropertyPage } = await import("@/app/dashboard/properties/[propertyId]/page");

async function render(
  role: "owner" | "staff",
  propertyId = PROPERTY_ID,
  query: Record<string, string> = {},
): Promise<string> {
  state.client = fakeSupabase((call) => {
    switch (call.table) {
      case "property":
        return ok({
          id: PROPERTY_ID,
          tenant_id: TENANT_ID,
          name: "Demo House",
          address: "Rua 1",
          timezone: "Europe/Lisbon",
          updated_at: "2026-12-14T10:11:12.123456+00:00",
        });
      case "property_unit":
        return ok([
          { id: UNIT_ID, name: "Sea View", chat_enabled: true, updated_at: "v" },
          { id: SECOND_UNIT_ID, name: "Garden Room", chat_enabled: true, updated_at: "v" },
        ]);
      case "kb_document":
        return ok(
          [
            { id: "k1", title: "Parking", property_unit_id: null, body: "Street.", secret: false },
            {
              id: "k2",
              title: "Wi-Fi",
              property_unit_id: UNIT_ID,
              body: MIXED_BODY,
              secret: false,
            },
            {
              id: "k3",
              title: "Key boxes",
              property_unit_id: null,
              body: MIXED_BODY,
              secret: false,
            },
            { id: "k4", title: "Safes", property_unit_id: null, body: MIXED_BODY, secret: true },
          ].map((row) => ({
            ...row,
            kind: "entry",
            updated_at: "v",
            confirmed_at: "2026-03-14T10:00:00+00:00",
            kb_review_due: row.id === "k1",
          })),
        );
      case "tenant":
        return ok({ plan: "free" });
      case "tenant_member":
        return ok([{ tenant_id: TENANT_ID, role }]);
      default:
        throw new Error(`unexpected table ${call.table}`);
    }
  }).client;
  return renderToStaticMarkup(
    createElement(
      Theme,
      null,
      await PropertyPage({
        params: Promise.resolve({ propertyId }),
        searchParams: Promise.resolve(query),
      }),
    ),
  );
}

describe("/dashboard/properties/[propertyId]", () => {
  it("counts a saved entry only on the exact parameter of the create redirect", async () => {
    captured.length = 0;
    await render("owner");
    await render("owner", undefined, { kb: "1" });
    expect(captured).toEqual([]);
    await render("owner", undefined, { kb: "saved" });
    expect(captured).toEqual([{ event: "kb_entry_saved", clearParam: "kb" }]);
  });

  it("shows the owner the edit form, Add unit, Add entry and Delete", async () => {
    const html = await render("owner");
    expect(html).toContain('value="Demo House"');
    expect(html).toContain('value="2026-12-14T10:11:12.123456+00:00"');
    expect(html).toContain("Europe/Lisbon");
    expect(html).toContain("Add unit");
    expect(html).toContain("Add entry");
    expect(html).toContain(">Delete<");
    expect(html).toContain("Whole property");
    expect(html).toContain("Sea View");
    expect(html).toContain("Guest messages (you answer in your Inbox): on");
  });

  it("shows staff the edit form and Add entry, but no Delete and no Add unit", async () => {
    const html = await render("staff");
    expect(html).toContain("Save property");
    expect(html).toContain("Add entry");
    expect(html).not.toContain(">Delete<");
    expect(html).not.toContain("Add unit");
  });

  it("warns only next to an unticked whole-property entry with several units' codes", async () => {
    const html = await render("owner");
    expect(html.split(WARNING_START)).toHaveLength(2);
    const keyBoxes = html.indexOf("Key boxes");
    const warning = html.indexOf(WARNING_START);
    expect(warning).toBeGreaterThan(keyBoxes);
    expect(warning).toBeLessThan(html.indexOf("Safes"));
    expect(html).not.toContain("5813");
  });

  it("warns next to a unit entry that names another unit", async () => {
    const html = await render("owner");
    const other = "This entry is only for Sea View, but it mentions Garden Room.";
    expect(html.split(other)).toHaveLength(2);
    expect(html.indexOf(other)).toBeGreaterThan(html.indexOf("Wi-Fi"));
    expect(html.indexOf(other)).toBeLessThan(html.indexOf("Key boxes"));
  });

  it("counts the entries due for review and offers Still true on them, to staff too", async () => {
    const html = await render("staff");
    expect(html).toContain("1 entry to review");
    expect(html.split("Last confirmed 14 March 2026")).toHaveLength(2);
    expect(html).toContain('aria-label="Still true: Parking"');
    expect(html).not.toContain('aria-label="Still true: Wi-Fi"');
  });

  it("is a 404 for an invalid id", async () => {
    await expect(render("owner", "nope")).rejects.toThrow("NOT_FOUND");
  });
});
