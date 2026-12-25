import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { assertCleanupAllowed, parseCleanupArgs } from "./e2e-cleanup-args";
import { cleanupE2e } from "./e2e-cleanup-core";
import { cleanupE2eAccounts, stripeErrorCode } from "./e2e-cleanup-stripe";
import { decideStripeKey, type StripeDecision } from "./e2e-stripe-key";
import { readSupabaseStatusEnv } from "./local-supabase-env";

// Deletes old end-to-end data (issue #327, app_docs/e2e.md). Uses the service role key, so it refuses
// a non-local Supabase unless E2E_ALLOW_CLEANUP=staging. With a Stripe test key it also deletes the
// connected accounts of the runs. Prints counts and ids only, never a key or an email. Never imported by app code.

const DAY_MS = 24 * 60 * 60 * 1000;

// Both values from the environment, or both from the local stack: never one of each.
async function readTarget(): Promise<{ url: string; key: string }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.E2E_SUPABASE_SERVICE_ROLE_KEY;
  if (url && key) {
    return { url, key };
  }
  if (url || key) {
    throw new Error(
      "set both NEXT_PUBLIC_SUPABASE_URL and E2E_SUPABASE_SERVICE_ROLE_KEY, or neither for the local stack",
    );
  }
  const status = await readSupabaseStatusEnv();
  if (!status?.API_URL || !status.SERVICE_ROLE_KEY) {
    throw new Error("local Supabase is not running (yarn supabase start)");
  }
  return { url: status.API_URL, key: status.SERVICE_ROLE_KEY };
}

// Returns the errors. A failed listing is one of them, so the database is still cleaned.
async function cleanStripe(decision: StripeDecision, cutoff: Date): Promise<string[]> {
  if (!decision.run) {
    console.log(`skipped the Stripe connected accounts: ${decision.reason}`);
    return [];
  }
  try {
    const result = await cleanupE2eAccounts(new Stripe(decision.key), { cutoff });
    console.log(`deleted ${result.accountsDeleted} Stripe connected accounts`);
    return result.errors;
  } catch (error) {
    return [`listing the Stripe connected accounts failed: ${stripeErrorCode(error)}`];
  }
}

async function main(): Promise<number> {
  const { olderThanDays } = parseCleanupArgs(process.argv.slice(2));
  const { url, key } = await readTarget();
  assertCleanupAllowed(url, process.env.E2E_ALLOW_CLEANUP);
  // Before anything is deleted: a live key stops the command here.
  const stripeDecision = decideStripeKey(process.env.STRIPE_SECRET_KEY);
  const cutoff = new Date(Date.now() - olderThanDays * DAY_MS);

  const service = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const stripeErrors = await cleanStripe(stripeDecision, cutoff);
  for (const error of stripeErrors) {
    console.error(error);
  }
  const result = await cleanupE2e(service, { cutoff });
  console.log(
    `deleted ${result.tenantsDeleted} tenants and ${result.usersDeleted} users, skipped ${result.usersSkipped} users who are still members of a tenant`,
  );
  for (const error of result.errors) {
    console.error(error);
  }
  return result.errors.length + stripeErrors.length > 0 ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
