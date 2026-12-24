import { Theme } from "@radix-ui/themes";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { kbListPath } from "@/lib/routes";
import { fakeSupabase, ok, type FakeCall } from "@/testing/fake-supabase";

const TENANT = { id: "00000000-0000-0000-0000-00000000000a", name: "Demo Host", plan: "free" };
const DUE = {
  id: "k1",
  title: "Parking",
  property_unit_id: null,
  confirmed_at: "2026-03-14T10:00:00+00:00",
  kb_review_due: true,
  property: { name: "Demo House" },
  property_unit: null,
};
const FRESH = {
  id: "k2",
  title: "Wi-Fi",
  property_unit_id: "u1",
  confirmed_at: "2026-12-01T10:00:00+00:00",
  kb_review_due: false,
  property: { name: "Demo House" },
  property_unit: { name: "Sea View" },
};

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/app/dashboard/kb/actions", () => ({
  confirmKbAction: vi.fn(),
  deleteKbAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

const { default: KbListPage } = await import("@/app/dashboard/kb/page");

async function render({
  entries = [],
  tenants = [TENANT],
  user = { id: "user" },
}: {
  entries?: unknown[];
  tenants?: unknown[];
  user?: { id: string } | null;
}): Promise<{ html: string; calls: FakeCall[] }> {
  const fake = fakeSupabase((call) => {
    switch (call.table) {
      case "tenant":
        return ok(tenants);
      case "kb_document":
        return ok(entries);
      default:
        throw new Error(`unexpected table ${call.table}`);
    }
  }, user);
  state.client = fake.client;
  const html = renderToStaticMarkup(createElement(Theme, null, await KbListPage()));
  return { html, calls: fake.calls };
}

describe("/dashboard/kb", () => {
  it("sends a visitor to login and back", async () => {
    await expect(render({ user: null })).rejects.toThrow(`REDIRECT:/login?next=${kbListPath}`);
  });

  it("sends a user without a membership to List your property", async () => {
    await expect(render({ tenants: [] })).rejects.toThrow("REDIRECT:/host/start");
  });

  it("lists the entries with property and unit names, without Delete", async () => {
    const { html, calls } = await render({ entries: [DUE, FRESH] });
    expect(html).toContain("1 entry to review");
    expect(html).toContain("(Demo House, Whole property)");
    expect(html).toContain("(Demo House, Sea View)");
    expect(html.split("Last confirmed 14 March 2026")).toHaveLength(2);
    expect(html).not.toContain(">Delete<");
    const read = calls.find((call) => call.table === "kb_document");
    expect(read?.columns).not.toContain("body");
  });

  it("says when there is no entry", async () => {
    expect((await render({})).html).toContain("No entries yet.");
  });
});
