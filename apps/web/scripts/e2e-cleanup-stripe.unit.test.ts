import { describe, expect, it, vi } from "vitest";
import { e2eEmail } from "./e2e-cleanup-core";
import { cleanupE2eAccounts, type CleanupStripe } from "./e2e-cleanup-stripe";

type Account = Awaited<ReturnType<CleanupStripe["accounts"]["list"]>>["data"][number];

const CUTOFF = new Date("2026-12-20T10:00:00.900Z");
const CUTOFF_SECONDS = Date.parse("2026-12-20T10:00:00Z") / 1000;

const marked = (id: string): Account => ({ id, email: null, metadata: { e2e: "e2e-run-tenant" } });

function fakeStripe(...pages: Account[][]) {
  const list = vi.fn<CleanupStripe["accounts"]["list"]>();
  pages.forEach((data, index) => {
    list.mockResolvedValueOnce({ data, has_more: index < pages.length - 1 });
  });
  const del = vi.fn<CleanupStripe["accounts"]["del"]>().mockResolvedValue({});
  return { accounts: { list, del } };
}

describe("cleanupE2eAccounts", () => {
  it("deletes marked accounts and unmarked ones with an e2e email, and keeps all others", async () => {
    const stripe = fakeStripe([
      marked("acct_marked"),
      { id: "acct_email", email: e2eEmail("e2e-run-host"), metadata: { tenant_id: "t1" } },
      { id: "acct_real", email: "host@example.com", metadata: { tenant_id: "t2" } },
      { id: "acct_other_mark", email: null, metadata: { e2e: "not-e2e-x" } },
      { id: "acct_tenant_only", metadata: { tenant_id: "t3" } },
    ]);
    expect(await cleanupE2eAccounts(stripe, { cutoff: CUTOFF })).toEqual({
      accountsDeleted: 2,
      errors: [],
    });
    expect(stripe.accounts.del.mock.calls).toEqual([["acct_marked"], ["acct_email"]]);
  });

  it("asks for accounts before the cutoff in whole seconds, and follows every page", async () => {
    const stripe = fakeStripe([marked("acct_1"), { id: "acct_2" }], [marked("acct_3")]);
    expect((await cleanupE2eAccounts(stripe, { cutoff: CUTOFF })).accountsDeleted).toBe(2);
    const first = { created: { lt: CUTOFF_SECONDS }, limit: 100 };
    expect(stripe.accounts.list.mock.calls).toEqual([
      [first],
      [{ ...first, starting_after: "acct_2" }],
    ]);
    expect(stripe.accounts.del.mock.calls).toEqual([["acct_1"], ["acct_3"]]);
  });

  it("goes on after a failing delete, and reports its code without the message", async () => {
    const stripe = fakeStripe([marked("acct_1"), marked("acct_2")]);
    stripe.accounts.del.mockRejectedValueOnce(
      Object.assign(new Error("host@example.com has a balance"), { code: "account_invalid" }),
    );
    expect(await cleanupE2eAccounts(stripe, { cutoff: CUTOFF })).toEqual({
      accountsDeleted: 1,
      errors: ["connected account acct_1: account_invalid"],
    });
  });

  it("refuses a prefix outside the namespace", async () => {
    const stripe = fakeStripe([marked("acct_1")]);
    await expect(cleanupE2eAccounts(stripe, { cutoff: CUTOFF, prefix: "" })).rejects.toThrow(
      "refusing a prefix",
    );
    expect(stripe.accounts.list).not.toHaveBeenCalled();
  });
});
