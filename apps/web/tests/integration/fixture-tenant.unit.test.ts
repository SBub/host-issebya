import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { cleanupFixture } from "./fixture-tenant";

type Users = { id: string; email: string }[];

interface Stub {
  client: SupabaseClient;
  deletedTenants: string[][];
  deletedUsers: string[];
  listCalls: number;
}

// A service client that records the deletes. listUsers returns `users`, or an error when `users`
// is null; the tenant delete returns an error when `tenantDeleteFails` is set.
function stubService({
  users,
  tenantDeleteFails = false,
}: {
  users: Users | null;
  tenantDeleteFails?: boolean;
}): Stub {
  const stub: Stub = {
    client: null as unknown as SupabaseClient,
    deletedTenants: [],
    deletedUsers: [],
    listCalls: 0,
  };
  const client = {
    from: () => ({
      delete: () => ({
        in: async (_column: string, values: string[]) => {
          if (tenantDeleteFails) {
            return { error: { message: "tenant boom" } };
          }
          stub.deletedTenants.push(values);
          return { error: null };
        },
      }),
      select: () => ({
        in: async () => ({ count: 0, error: null }),
      }),
    }),
    auth: {
      admin: {
        deleteUser: async (id: string) => {
          stub.deletedUsers.push(id);
          return { error: null };
        },
        listUsers: async () => {
          stub.listCalls++;
          return users === null
            ? { data: { users: [] }, error: { message: "boom" } }
            : { data: { users }, error: null };
        },
      },
    },
  };
  stub.client = client as unknown as SupabaseClient;
  return stub;
}

const TENANT = "11111111-1111-4111-8111-111111111111";
const KNOWN = "22222222-2222-4222-8222-222222222222";
const LATE = "33333333-3333-4333-8333-333333333333";

describe("cleanupFixture", () => {
  it("deletes the tenants and known users even when listing the users fails", async () => {
    const stub = stubService({ users: null });
    await expect(
      cleanupFixture(stub.client, {
        tenantIds: [TENANT],
        userIds: [KNOWN],
        emails: ["a@test.local"],
      }),
    ).rejects.toThrow("listing the users");
    expect(stub.deletedTenants).toEqual([[TENANT]]);
    expect(stub.deletedUsers).toEqual([KNOWN]);
  });

  it("still deletes the users found by email when the tenant delete fails", async () => {
    const stub = stubService({
      users: [{ id: LATE, email: "late@test.local" }],
      tenantDeleteFails: true,
    });
    await expect(
      cleanupFixture(stub.client, {
        tenantIds: [TENANT],
        userIds: [KNOWN],
        emails: ["late@test.local"],
      }),
    ).rejects.toThrow("deleting the tenants");
    expect(stub.listCalls).toBe(1);
    expect(stub.deletedUsers).toEqual([LATE]);
  });

  it("deletes each user once and returns zero leftovers", async () => {
    const stub = stubService({
      users: [
        { id: KNOWN, email: "Known@test.local" },
        { id: LATE, email: "late@test.local" },
        { id: "44444444-4444-4444-8444-444444444444", email: "other@test.local" },
      ],
    });
    const leftovers = await cleanupFixture(stub.client, {
      tenantIds: [TENANT],
      userIds: [KNOWN],
      emails: ["known@test.local", "late@test.local"],
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
    expect(stub.deletedTenants).toEqual([[TENANT]]);
    expect(stub.deletedUsers).toEqual([KNOWN, LATE]);
  });
});
