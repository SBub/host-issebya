import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { sessionExpiredPath } from "@/lib/routes";
import { fakeSupabase, ok, type FakeResult } from "@/testing/fake-supabase";

const GUEST = { id: "00000000-0000-0000-0003-0000000000d1" };
const LIVE_UNIT = "00000000-0000-0000-0002-00000000000a";
const DELETED_CONVERSATION = "00000000-0000-0000-0004-0000000000dd";
const LIVE_CONVERSATION = "00000000-0000-0000-0004-00000000000a";

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));
vi.mock("next/headers", async () => {
  const { CURRENT_PATH_HEADER } = await import("@/lib/routes");
  return { headers: async () => new Headers({ [CURRENT_PATH_HEADER]: "/chats" }) };
});

const { default: ChatsPage } = await import("@/app/chats/page");

async function render(unitAnswer: FakeResult & { status?: number }): Promise<string> {
  const { client } = fakeSupabase((call) => {
    if (call.table === "guest") return ok(GUEST);
    if (call.table === "conversation") {
      return ok([
        {
          id: LIVE_CONVERSATION,
          status: "open",
          property_unit_id: LIVE_UNIT,
          created_at: "2026-12-14T10:00:00Z",
        },
        {
          id: DELETED_CONVERSATION,
          status: "open",
          property_unit_id: null,
          created_at: "2026-12-13T10:00:00Z",
        },
      ]);
    }
    throw new Error(`unexpected table ${call.table}`);
  });
  state.client = Object.assign(client, { rpc: async () => unitAnswer });
  return renderToStaticMarkup(await ChatsPage());
}

describe("/chats", () => {
  it("links a live unit to its stay page and a deleted unit to its history", async () => {
    const html = await render(
      ok([{ id: LIVE_UNIT, name: "Sea View Apartment", property_name: "Seaside House" }]),
    );
    expect(html).toContain(`href="/stay/${LIVE_UNIT}"`);
    expect(html).toContain("Seaside House, Sea View Apartment");
    expect(html).toContain(`href="/chats/${DELETED_CONVERSATION}"`);
    expect(html).toContain("Unit no longer listed");
  });

  it("signs the user out when the unit lookup hits an auth error", async () => {
    await expect(
      render({ data: null, error: { code: "PGRST301", message: "JWT expired" }, status: 401 }),
    ).rejects.toThrow(`REDIRECT:${sessionExpiredPath("/chats")}`);
  });
});
