import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saveProfileConsent } from "@/lib/analytics-consent-store";
import {
  cleanupFixture,
  createFixtureTenant,
  localServiceClient,
  signedInClient,
  type FixtureTenant,
} from "./fixture-tenant";
import { anonClient, localSupabase, skipOrFail } from "./local-supabase";

// The stored analytics choice (issue #270) through the real API and session: a login saves, changes
// and reads its own; another login reads nothing of it; anon is refused.

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping analytics consent integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping analytics consent integration test: no local service role key in yarn supabase status -o env",
  );
}

describe.skipIf(!env || !service)("analytics consent against local Supabase", () => {
  const fixtures: FixtureTenant[] = [];

  beforeAll(async () => {
    if (!env || !service) return;
    fixtures.push(await createFixtureTenant(service, env));
    fixtures.push(await createFixtureTenant(service, env));
  });

  afterAll(async () => {
    if (!service) return;
    const userIds = fixtures.map((fixture) => fixture.host.userId);
    const leftovers = await cleanupFixture(service, {
      tenantIds: fixtures.map((fixture) => fixture.tenantId),
      userIds,
      emails: [],
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
    const { count } = await service
      .from("user_profile")
      .select("user_id", { count: "exact", head: true })
      .in("user_id", userIds);
    expect(count).toBe(0);
  });

  it("is saved, changed and read only by its own login", async () => {
    if (!env) return;
    const [mine, other] = fixtures as [FixtureTenant, FixtureTenant];
    const me = await signedInClient(env, mine.host);
    const read = () => me.from("user_profile").select("user_id, analytics_consent");

    expect(await saveProfileConsent(me, "granted")).toBe(true);
    expect((await read()).data).toEqual([
      { user_id: mine.host.userId, analytics_consent: "granted" },
    ]);
    expect(await saveProfileConsent(me, "denied")).toBe(true);
    expect((await read()).data).toEqual([
      { user_id: mine.host.userId, analytics_consent: "denied" },
    ]);

    const them = await signedInClient(env, other.host);
    const seen = await them.from("user_profile").select("user_id");
    expect(seen.error).toBeNull();
    expect(seen.data).toEqual([]);

    const anon = anonClient(env);
    expect((await anon.from("user_profile").select("user_id")).error?.code).toBe("42501");
    expect((await anon.rpc("set_analytics_consent", { consent: "granted" })).error?.code).toBe(
      "42501",
    );
  });
});
