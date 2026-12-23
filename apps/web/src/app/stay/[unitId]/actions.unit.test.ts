import { beforeEach, describe, expect, it, vi } from "vitest";

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const STAY_PATH = `/stay/${UNIT_ID}`;
const CONVERSATION_ID = "00000000-0000-0000-0004-00000000000a";

type RpcResult = {
  data: unknown;
  error: { code: string; message: string; details?: string } | null;
};

const state = vi.hoisted(() => ({
  ensureConversation: { data: null, error: null } as RpcResult,
  user: { id: "00000000-0000-0000-0000-0000000000d1" } as { id: string } | null,
  rpcCalls: [] as [string, unknown][],
}));

const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

vi.mock("next/cache", () => ({ revalidatePath }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user } }),
    },
    rpc: async (name: string, params: unknown) => {
      state.rpcCalls.push([name, params]);
      if (name === "ensure_guest") return { data: { id: "guest" }, error: null };
      if (name === "ensure_conversation") return state.ensureConversation;
      throw new Error(`unexpected rpc ${name}`);
    },
  }),
}));

const { openStayChat, startChat } = await import("@/app/stay/[unitId]/actions");

const LIMITED: RpcResult = {
  data: null,
  error: { code: "PT429", message: "too many new conversations", details: "18000" },
};

describe("openStayChat", () => {
  it("returns the conversation limit with the seconds to wait", async () => {
    state.ensureConversation = LIMITED;
    expect(await openStayChat(UNIT_ID)).toEqual({ kind: "limited", retryAfterSeconds: 18_000 });
  });

  it("returns unavailable on 42501", async () => {
    state.ensureConversation = { data: null, error: { code: "42501", message: "chat off" } };
    expect(await openStayChat(UNIT_ID)).toEqual({ kind: "unavailable" });
  });
});

describe("startChat", () => {
  beforeEach(() => {
    revalidatePath.mockClear();
  });

  it("redirects back to the stay page on any 42501, whatever the wording", async () => {
    state.ensureConversation = { data: null, error: { code: "42501", message: "any wording" } };
    await expect(startChat(UNIT_ID)).rejects.toThrow(`REDIRECT:${STAY_PATH}`);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("redirects back to the stay page on the conversation limit", async () => {
    state.ensureConversation = LIMITED;
    await expect(startChat(UNIT_ID)).rejects.toThrow(`REDIRECT:${STAY_PATH}`);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("throws on any other error", async () => {
    state.ensureConversation = { data: null, error: { code: "P0002", message: "no guest" } };
    await expect(startChat(UNIT_ID)).rejects.toThrow("Could not open the conversation");
  });

  it("revalidates the chats and redirects to the conversation on success", async () => {
    state.ensureConversation = { data: { id: CONVERSATION_ID }, error: null };
    await expect(startChat(UNIT_ID)).rejects.toThrow(`REDIRECT:/chats/${CONVERSATION_ID}`);
    expect(revalidatePath).toHaveBeenCalledWith("/chats", "layout");
  });

  it("sends a visitor without a session to login and back to the stay page", async () => {
    state.user = null;
    await expect(startChat(UNIT_ID)).rejects.toThrow(
      `REDIRECT:/login?next=${encodeURIComponent(STAY_PATH)}`,
    );
    state.user = { id: "00000000-0000-0000-0000-0000000000d1" };
  });
});
