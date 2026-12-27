import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { E2E_PREFIX, isE2eEmail } from "../../scripts/e2e-cleanup-core";
import { ANALYTICS_CONSENT_COOKIE } from "../../src/lib/analytics-consent";
import type { E2eNames } from "./namespace";
import { loadTarget } from "./target";

// Test users and host data. The service role client only creates users, reads login codes and
// makes an e2e tenant bookable; all other data is written with the user's own session, as the app does.

function newClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function check(error: { message: string } | null, what: string): void {
  if (error) {
    throw new Error(`[e2e] ${what} failed: ${error.message}`);
  }
}

function assertE2eEmail(email: string): void {
  if (!isE2eEmail(email)) {
    throw new Error("[e2e] refusing a user outside the e2e namespace");
  }
}

async function serviceClient(): Promise<SupabaseClient> {
  const { supabaseUrl, serviceRoleKey } = await loadTarget();
  return newClient(supabaseUrl, serviceRoleKey);
}

export async function createUser(email: string): Promise<void> {
  assertE2eEmail(email);
  const service = await serviceClient();
  const { error } = await service.auth.admin.createUser({ email, email_confirm: true });
  check(error, "creating a user");
}

// A fresh 6-digit login code. It replaces the code of any email already sent, and no mailbox is read.
async function loginCode(email: string): Promise<string> {
  assertE2eEmail(email);
  const service = await serviceClient();
  const { data, error } = await service.auth.admin.generateLink({ type: "magiclink", email });
  check(error, "reading a login code");
  const code = data.properties?.email_otp;
  if (!code) {
    throw new Error("[e2e] the login link has no code");
  }
  return code;
}

// Logs in through the real form. The page must already show it; the caller asserts where it lands.
// Hosted Supabase allows one code per address every 60 seconds (local: 1 second), and reading a code
// for a setup session counts too. When the form shows that limit, wait the seconds it names and ask
// again, as a person would; the test's timeout grows by the same amount.
export async function login(page: Page, email: string): Promise<void> {
  const codeField = page.getByLabel("Code", { exact: true });
  const tooSoon = page.getByText(/you can only request this after \d+ seconds/i);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(codeField.or(tooSoon)).toBeVisible();
  if (await tooSoon.isVisible()) {
    const seconds = Number((await tooSoon.textContent())?.match(/(\d+) seconds/)?.[1] ?? 60) + 2;
    test.info().setTimeout(test.info().timeout + seconds * 1000);
    await page.waitForTimeout(seconds * 1000);
    await page.getByRole("button", { name: "Send code" }).click();
  }
  await expect(codeField).toBeVisible();
  await codeField.fill(await loginCode(email));
  await page.getByRole("button", { name: "Log in", exact: true }).click();
}

// A host on the Free plan with one property and one unit that takes guest messages, created with the
// host's own session under RLS.
export async function createHostWithUnit(
  names: E2eNames,
): Promise<{ tenantId: string; unitId: string }> {
  await createUser(names.hostEmail);
  const { supabaseUrl, anonKey } = await loadTarget();
  const host = newClient(supabaseUrl, anonKey);
  const session = await host.auth.verifyOtp({
    email: names.hostEmail,
    token: await loginCode(names.hostEmail),
    type: "email",
  });
  check(session.error, "logging the host in");

  check((await host.rpc("create_tenant", { name: names.tenant })).error, "creating the tenant");
  const tenant = await host.from("tenant").select("id").single();
  check(tenant.error, "reading the tenant");
  const tenantId = (tenant.data as { id: string }).id;

  const property = await host
    .from("property")
    .insert({ tenant_id: tenantId, name: names.property, timezone: "Europe/Lisbon" })
    .select("id")
    .single();
  check(property.error, "creating the property");

  const unit = await host
    .from("property_unit")
    .insert({
      tenant_id: tenantId,
      property_id: (property.data as { id: string }).id,
      type: "apartment",
      name: names.unit,
      max_guests: 2,
      nightly_price_cents: 10000,
      currency: "EUR",
      chat_enabled: true,
    })
    .select("id")
    .single();
  check(unit.error, "creating the unit");
  return { tenantId, unitId: (unit.data as { id: string }).id };
}

// Marks an e2e tenant as ready for bookings, which a host reaches only by finishing Stripe's own
// onboarding form. The account id is made up: a guest's payment goes to the platform and never names it.
export async function allowBookings(tenantId: string): Promise<void> {
  const service = await serviceClient();
  const { data, error } = await service
    .from("tenant")
    .update({
      stripe_account_id: `acct_e2e_${randomUUID()}`,
      stripe_account_transfers_active: true,
      stripe_account_payouts_enabled: true,
    })
    .eq("id", tenantId)
    .like("name", `${E2E_PREFIX}%`)
    .select("id");
  check(error, "allowing bookings");
  if (data?.length !== 1) {
    throw new Error("[e2e] refusing a tenant outside the e2e namespace");
  }
}

// The consent banner is fixed at the bottom left and can cover a form's button.
export async function declineAnalytics(context: BrowserContext): Promise<void> {
  const { baseUrl } = await loadTarget();
  await context.addCookies([{ name: ANALYTICS_CONSENT_COOKIE, value: "denied", url: baseUrl }]);
}
