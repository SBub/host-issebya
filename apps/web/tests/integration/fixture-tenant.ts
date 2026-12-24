import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isLocalUrl, readSupabaseStatusEnv } from "../../scripts/local-supabase-env";
import { DEMO_SEED } from "./demo-seed";

// Test-only, local-only: the single file under apps/web/tests/ that uses the service role key. It
// reads the key from `yarn supabase status -o env`, never from an env file or process.env, refuses
// a non-local API URL and never logs the key. The service client only sets up and tears down: it
// creates a fresh tenant with an owner, a property and a chat-enabled unit, and deletes the
// tenants and users a test created, and flips the local database switch for bookings
// (holdBookingsEnabled). The code under test keeps using the anon key and the user's session.
// Nothing under src/ ever imports this file.
//
// Deleting a tenant cascades its properties, units, conversations, messages and memberships;
// deleting an auth user cascades its guest row and, through it, every conversation and message of
// that guest, wherever they live (also on a seeded unit).

type Stack = { url: string; anonKey: string };

interface FixtureHost {
  email: string;
  password: string;
  userId: string;
}

export interface FixtureTenant {
  tenantId: string;
  tenantName: string;
  propertyId: string;
  unitId: string;
  host: FixtureHost;
}

interface FixtureLeftovers {
  guest: number;
  conversation: number;
  message: number;
  tenant: number;
}

const SEEDED_IDS: ReadonlySet<string> = new Set([
  DEMO_SEED.hostUserId,
  DEMO_SEED.tenantId,
  DEMO_SEED.hostBUserId,
  DEMO_SEED.hostBTenantId,
]);

function check(error: { message: string } | null, what: string): void {
  if (error) {
    throw new Error(`[fixture-tenant] ${what} failed: ${error.message}`);
  }
}

// Sets platform_setting.bookings_enabled, the database switch for bookings (issue #197), on the
// local stack and returns the value it had. Only holdBookingsEnabled calls it, under the lock.
async function setBookingsEnabled(service: SupabaseClient, enabled: boolean): Promise<boolean> {
  const read = await service.from("platform_setting").select("bookings_enabled").single();
  check(read.error, "reading platform_setting");
  const previous = (read.data as { bookings_enabled: boolean }).bookings_enabled;
  const write = await service
    .from("platform_setting")
    .update({ bookings_enabled: enabled })
    .eq("id", true);
  check(write.error, "setting platform_setting.bookings_enabled");
  return previous;
}

// The switch is one row shared by every test file and every checkout on this machine, so only one
// file at a time may save, set and restore it: otherwise one file's restore turns bookings off
// under another. The lock is a listening port on 127.0.0.1 (free in this project's 5453x range),
// which works across processes and which the OS frees when a run crashes.
const BOOKINGS_SWITCH_LOCK_PORT = 54538;
const BOOKINGS_SWITCH_WAIT_MS = 90_000;

// The beforeAll timeout of a test that calls holdBookingsEnabled: the wait plus the setup itself.
export const BOOKINGS_SWITCH_HOOK_TIMEOUT_MS = BOOKINGS_SWITCH_WAIT_MS + 30_000;

// The listening server, or null when another holder has the port.
function tryLockBookingsSwitch(): Promise<Server | null> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        resolve(null);
      } else {
        reject(error);
      }
    });
    server.listen({ port: BOOKINGS_SWITCH_LOCK_PORT, host: "127.0.0.1" }, () => resolve(server));
  });
}

async function lockBookingsSwitch(): Promise<() => Promise<void>> {
  const deadline = Date.now() + BOOKINGS_SWITCH_WAIT_MS;
  for (;;) {
    const server = await tryLockBookingsSwitch();
    if (server) {
      return () => new Promise((resolve) => server.close(() => resolve()));
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `[fixture-tenant] the bookings switch lock (127.0.0.1:${BOOKINGS_SWITCH_LOCK_PORT}) is still held after ${BOOKINGS_SWITCH_WAIT_MS} ms`,
      );
    }
    await sleep(100);
  }
}

// Turns the bookings switch on for one test file, waiting for any other holder. Call the returned
// function in afterAll: it restores the previous value and lets the next file in.
export async function holdBookingsEnabled(service: SupabaseClient): Promise<() => Promise<void>> {
  const unlock = await lockBookingsSwitch();
  try {
    const previous = await setBookingsEnabled(service, true);
    return async () => {
      try {
        await setBookingsEnabled(service, previous);
      } finally {
        await unlock();
      }
    };
  } catch (error) {
    await unlock();
    throw error;
  }
}

// The service role client of the local stack, or null when it is not running, the key is missing
// or the URL is not local.
export async function localServiceClient(): Promise<SupabaseClient | null> {
  const status = await readSupabaseStatusEnv();
  const url = status?.API_URL;
  const key = status?.SERVICE_ROLE_KEY;
  if (!url || !key || !isLocalUrl(url)) {
    return null;
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function signedInClient(stack: Stack, host: FixtureHost): Promise<SupabaseClient> {
  const client = createClient(stack.url, stack.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({
    email: host.email,
    password: host.password,
  });
  check(error, "signing the host in");
  return client;
}

// The id of the user the client is logged in as, so a test can delete every user it created.
export async function trackUser(client: SupabaseClient): Promise<string> {
  const { data, error } = await client.auth.getUser();
  check(error, "reading the user");
  if (!data.user) {
    throw new Error("[fixture-tenant] the client has no user");
  }
  return data.user.id;
}

// The ids of the users with these emails (case-insensitive), for cleanup. The user exists from
// signInWithOtp on, so a test records the email before it logs in and cleanupFixture resolves the
// ids in afterAll, even when the mail read or the code check failed. deleteFixture still refuses
// the seeded ids.
export async function userIdsByEmail(service: SupabaseClient, emails: string[]): Promise<string[]> {
  if (emails.length === 0) {
    return [];
  }
  const wanted = new Set(emails.map((email) => email.toLowerCase()));
  const ids: string[] = [];
  const perPage = 1000;
  for (let page = 1; ; page++) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage });
    check(error, "listing the users");
    for (const user of data.users) {
      if (user.email && wanted.has(user.email.toLowerCase())) {
        ids.push(user.id);
      }
    }
    if (data.users.length < perPage) {
      return ids;
    }
  }
}

async function populate(
  service: SupabaseClient,
  stack: Stack,
  fixture: FixtureTenant,
  plan: "free" | "pro",
): Promise<void> {
  const { tenantId, tenantName, propertyId, unitId, host } = fixture;
  const short = tenantId.slice(0, 8);
  check(
    (await service.from("tenant").insert({ id: tenantId, name: tenantName, plan })).error,
    "creating the tenant",
  );
  check(
    (
      await service
        .from("tenant_member")
        .insert({ tenant_id: tenantId, user_id: host.userId, role: "owner" })
    ).error,
    "creating the owner membership",
  );

  // The property by the owner's own session (the service role may not run the timezone check).
  const owner = await signedInClient(stack, host);
  check(
    (
      await owner.from("property").insert({
        id: propertyId,
        tenant_id: tenantId,
        name: `Fixture House ${short}`,
        address: "Rua do Teste 1, Lisbon",
        timezone: "Europe/Lisbon",
      })
    ).error,
    "creating the property",
  );
  // The unit by the service role: a fixed id is not in the member INSERT grant (issue #217).
  check(
    (
      await service.from("property_unit").insert({
        id: unitId,
        tenant_id: tenantId,
        property_id: propertyId,
        type: "apartment",
        name: `Fixture Apartment ${short}`,
        description: "A test apartment.",
        max_guests: 2,
        nightly_price_cents: 10000,
        currency: "EUR",
        check_in_time: "15:00",
        check_out_time: "11:00",
        amenities: ["Wi-Fi"],
        house_rules: "No smoking.",
        chat_enabled: true,
      })
    ).error,
    "creating the unit",
  );
}

// A fresh tenant (plan pro by default) with a chat-enabled unit. On any failure the partial fixture is deleted
// before the error is rethrown.
export async function createFixtureTenant(
  service: SupabaseClient,
  stack: Stack,
  { plan = "pro" }: { plan?: "free" | "pro" } = {},
): Promise<FixtureTenant> {
  const email = `fixture-host-${randomUUID()}@test.local`;
  const password = randomUUID();
  const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
  check(created.error, "creating the host user");
  const userId = created.data.user?.id;
  if (!userId) {
    throw new Error("[fixture-tenant] creating the host user returned no user");
  }
  const tenantId = randomUUID();
  const fixture: FixtureTenant = {
    tenantId,
    tenantName: `Fixture ${tenantId.slice(0, 8)}`,
    propertyId: randomUUID(),
    unitId: randomUUID(),
    host: { email, password, userId },
  };
  try {
    await populate(service, stack, fixture, plan);
  } catch (error) {
    await deleteFixture(service, { tenantIds: [fixture.tenantId], userIds: [userId] });
    throw error;
  }
  return fixture;
}

async function countIn(
  service: SupabaseClient,
  table: string,
  column: string,
  values: string[],
): Promise<number> {
  if (values.length === 0) {
    return 0;
  }
  const { count, error } = await service
    .from(table)
    .select("id", { count: "exact", head: true })
    .in(column, values);
  check(error, `counting ${table}`);
  return count ?? 0;
}

// Deletes the tenants and users a test created and counts what is left of them. Refuses a seeded
// id: the demo data is never deleted.
export async function deleteFixture(
  service: SupabaseClient,
  { tenantIds, userIds }: { tenantIds: string[]; userIds: string[] },
): Promise<FixtureLeftovers> {
  const seeded = [...tenantIds, ...userIds].filter((id) => SEEDED_IDS.has(id));
  if (seeded.length > 0) {
    throw new Error(`[fixture-tenant] refusing to delete seeded ids: ${seeded.join(", ")}`);
  }
  if (tenantIds.length > 0) {
    check(
      (await service.from("tenant").delete().in("id", tenantIds)).error,
      "deleting the tenants",
    );
  }
  for (const userId of userIds) {
    check((await service.auth.admin.deleteUser(userId)).error, "deleting a user");
  }
  return {
    guest: await countIn(service, "guest", "user_id", userIds),
    conversation: await countIn(service, "conversation", "tenant_id", tenantIds),
    message: await countIn(service, "message", "tenant_id", tenantIds),
    tenant: await countIn(service, "tenant", "id", tenantIds),
  };
}

// The afterAll cleanup of a test that also records emails. The tenants and the known users go
// first, so a failure to list the users never leaves the fixture tenants behind; then the users
// found by email are deleted. Both phases always run, and any error is rethrown at the end.
export async function cleanupFixture(
  service: SupabaseClient,
  { tenantIds, userIds, emails }: { tenantIds: string[]; userIds: string[]; emails: string[] },
): Promise<FixtureLeftovers> {
  const errors: unknown[] = [];
  let leftovers: FixtureLeftovers = { guest: 0, conversation: 0, message: 0, tenant: 0 };
  try {
    leftovers = await deleteFixture(service, { tenantIds, userIds });
  } catch (error) {
    errors.push(error);
  }
  try {
    const known = new Set(userIds);
    const late = (await userIdsByEmail(service, emails)).filter((id) => !known.has(id));
    if (late.length > 0) {
      const rest = await deleteFixture(service, { tenantIds: [], userIds: late });
      leftovers = { ...leftovers, guest: leftovers.guest + rest.guest };
    }
  } catch (error) {
    errors.push(error);
  }
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, "[fixture-tenant] cleanup failed");
  }
  return leftovers;
}
