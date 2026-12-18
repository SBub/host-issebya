import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Test-only, local-only: a fresh tenant an integration test owns. The service role client of
// ../outbox/local-service-stack creates the tenant on plan pro, its owner (an auth user with a
// password), the membership and the chat unit (a fixed id is not in the member INSERT grant), and
// deletes it all afterwards; the property is inserted by the owner's own session (the service role
// may not run the timezone check). The code
// under test keeps using the anon key, minted agent tokens or a user session. Deleting the tenant
// cascades its properties, units, conversations, messages, questions, kb documents, outbox rows,
// quota rows, usage events, llm calls and memberships; deleting an auth user cascades its guest row.

export interface FixtureHost {
  email: string;
  password: string;
  userId: string;
}

export interface FixtureTenant {
  tenantId: string;
  propertyId: string;
  unitId: string;
  host: FixtureHost;
}

export interface FixtureLeftovers {
  unanswered_question: number;
  conversation: number;
  message: number;
  kb_document: number;
  guest: number;
  tenant_quota: number;
  usage_event: number;
  llm_call: number;
}

function check(error: { message: string } | null, what: string): void {
  if (error) {
    throw new Error(`[fixture-tenant] ${what} failed: ${error.message}`);
  }
}

export function signedInClient(
  stack: { url: string; anonKey: string },
  host: FixtureHost,
): Promise<SupabaseClient> {
  const client = createClient(stack.url, stack.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client.auth
    .signInWithPassword({ email: host.email, password: host.password })
    .then(({ error }) => {
      check(error, "signing the host in");
      return client;
    });
}

async function populate(
  service: SupabaseClient,
  stack: { url: string; anonKey: string },
  fixture: FixtureTenant,
): Promise<void> {
  const { tenantId, propertyId, unitId, host } = fixture;
  const short = tenantId.slice(0, 8);
  check(
    (await service.from("tenant").insert({ id: tenantId, name: `Fixture ${short}`, plan: "pro" }))
      .error,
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

// On any failure the partial fixture is deleted before the error is rethrown.
export async function createFixtureTenant(
  service: SupabaseClient,
  stack: { url: string; anonKey: string },
): Promise<FixtureTenant> {
  const email = `fixture-host-${randomUUID()}@test.local`;
  const password = randomUUID();
  const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
  check(created.error, "creating the host user");
  const userId = created.data.user?.id;
  if (!userId) {
    throw new Error("[fixture-tenant] creating the host user returned no user");
  }
  const fixture: FixtureTenant = {
    tenantId: randomUUID(),
    propertyId: randomUUID(),
    unitId: randomUUID(),
    host: { email, password, userId },
  };
  try {
    await populate(service, stack, fixture);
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
    .select("*", { count: "exact", head: true })
    .in(column, values);
  check(error, `counting ${table}`);
  return count ?? 0;
}

export async function deleteFixture(
  service: SupabaseClient,
  { tenantIds, userIds }: { tenantIds: string[]; userIds: string[] },
): Promise<FixtureLeftovers> {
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
    unanswered_question: await countIn(service, "unanswered_question", "tenant_id", tenantIds),
    conversation: await countIn(service, "conversation", "tenant_id", tenantIds),
    message: await countIn(service, "message", "tenant_id", tenantIds),
    kb_document: await countIn(service, "kb_document", "tenant_id", tenantIds),
    guest: await countIn(service, "guest", "user_id", userIds),
    tenant_quota: await countIn(service, "tenant_quota", "tenant_id", tenantIds),
    usage_event: await countIn(service, "usage_event", "tenant_id", tenantIds),
    llm_call: await countIn(service, "llm_call", "tenant_id", tenantIds),
  };
}
