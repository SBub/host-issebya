import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanupE2e } from "../../scripts/e2e-cleanup-core";
import {
  cleanupFixture,
  createFixtureTenant,
  localServiceClient,
  type FixtureTenant,
} from "./fixture-tenant";
import { localSupabase, skipOrFail } from "./local-supabase";

const DAY_MS = 24 * 60 * 60 * 1000;

const env = await localSupabase();
const service = env ? await localServiceClient() : null;
if (!env || !service) {
  skipOrFail("Skipping the e2e cleanup test: local Supabase is not running (yarn supabase start)");
}

describe.skipIf(!env || !service)("cleanupE2e", () => {
  const db = service as SupabaseClient;
  // Longer than the real prefix, so the test never deletes the data of an e2e run.
  const random = randomUUID().slice(0, 8);
  const prefix = `e2e-cleanuptest${random}-`;
  const longAgo = new Date(Date.now() - 30 * DAY_MS).toISOString();
  const cutoff = new Date(Date.now() - 7 * DAY_MS);

  const tenants = { old: randomUUID(), recent: randomUUID(), decoy: randomUUID() };
  const emails = {
    member: `delivered+${prefix}member@resend.dev`,
    guest: `delivered+${prefix}guest@resend.dev`,
    decoy: `delivered+not-${prefix}user@resend.dev`,
    otherDomain: `delivered+${prefix}user@test.local`,
  };
  const userIds: Record<string, string> = {};
  let fixture: FixtureTenant | undefined;

  async function existing(table: string, ids: string[]): Promise<string[]> {
    const { data, error } = await db.from(table).select("id").in("id", ids);
    expect(error).toBeNull();
    return (data ?? []).map((row) => row.id as string).sort();
  }

  async function userExists(id: string | undefined): Promise<boolean> {
    const { data } = await db.auth.admin.getUserById(String(id));
    return data.user !== null;
  }

  beforeAll(async () => {
    fixture = await createFixtureTenant(db, env!);
    for (const [key, email] of Object.entries(emails)) {
      const { data, error } = await db.auth.admin.createUser({ email, email_confirm: true });
      expect(error).toBeNull();
      userIds[key] = data.user!.id;
    }
    const inserted = await db.from("tenant").insert([
      { id: tenants.old, name: `${prefix}old`, created_at: longAgo },
      { id: tenants.recent, name: `${prefix}recent`, created_at: new Date().toISOString() },
      { id: tenants.decoy, name: `not-${prefix}old`, created_at: longAgo },
    ]);
    expect(inserted.error).toBeNull();
    const member = await db
      .from("tenant_member")
      .insert({ tenant_id: tenants.old, user_id: userIds.member, role: "owner" });
    expect(member.error).toBeNull();
  });

  afterAll(async () => {
    const leftovers = await cleanupFixture(db, {
      tenantIds: [...Object.values(tenants), ...(fixture ? [fixture.tenantId] : [])],
      userIds: fixture ? [fixture.host.userId] : [],
      emails: Object.values(emails),
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
  });

  it("refuses a prefix outside the e2e namespace", async () => {
    await expect(cleanupE2e(db, { cutoff, prefix: "" })).rejects.toThrow("refusing");
    await expect(cleanupE2e(db, { cutoff, prefix: "Fixture" })).rejects.toThrow("refusing");
  });

  it("deletes only the old prefixed tenant, then the recent rows with a later cutoff", async () => {
    const all = Object.values(tenants);

    expect(await cleanupE2e(db, { cutoff, prefix })).toEqual({
      tenantsDeleted: 1,
      usersDeleted: 0,
      usersSkipped: 0,
      errors: [],
    });
    expect(await existing("tenant", all)).toEqual([tenants.recent, tenants.decoy].sort());
    expect(await userExists(userIds.member)).toBe(true);

    // A user's created_at cannot be set, so the users go with a cutoff after their creation.
    const later = new Date(Date.now() + DAY_MS);
    expect(await cleanupE2e(db, { cutoff: later, prefix })).toEqual({
      tenantsDeleted: 1,
      usersDeleted: 2,
      usersSkipped: 0,
      errors: [],
    });
    expect(await existing("tenant", all)).toEqual([tenants.decoy]);
    expect(await userExists(userIds.member)).toBe(false);
    expect(await userExists(userIds.guest)).toBe(false);

    // Everything that only looks like e2e data, and everybody else's, is still there.
    expect(await userExists(userIds.decoy)).toBe(true);
    expect(await userExists(userIds.otherDomain)).toBe(true);
    expect(await userExists(fixture?.host.userId)).toBe(true);
    expect(await existing("tenant", [fixture!.tenantId])).toEqual([fixture!.tenantId]);
    expect(await existing("property_unit", [fixture!.unitId])).toEqual([fixture!.unitId]);
  });

  it("skips a prefixed user who is still a member of another tenant", async () => {
    const email = `delivered+${prefix}kept@resend.dev`;
    emails.member = email;
    const { data } = await db.auth.admin.createUser({ email, email_confirm: true });
    const userId = data.user!.id;
    const added = await db
      .from("tenant_member")
      .insert({ tenant_id: tenants.decoy, user_id: userId, role: "owner" });
    expect(added.error).toBeNull();

    const later = new Date(Date.now() + DAY_MS);
    const result = await cleanupE2e(db, { cutoff: later, prefix });
    expect(result).toEqual({ tenantsDeleted: 0, usersDeleted: 0, usersSkipped: 1, errors: [] });
    expect(await userExists(userId)).toBe(true);
  });
});
