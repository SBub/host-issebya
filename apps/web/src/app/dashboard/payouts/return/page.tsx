import Link from "next/link";
import { REFRESH_FAILED_TEXT } from "@/lib/connect";
import {
  CONNECT_ACCOUNT_REFRESH,
  connectRefreshEventId,
  sendConnectEvent,
} from "@/lib/connect-events";
import { loadPayoutsTenant } from "@/lib/connect-tenant";
import { payoutsPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// Where Stripe onboarding returns to. It never writes the tenant: it asks the agent to read the
// account from Stripe, then sends the owner back to the Payouts page.
export default async function PayoutsReturnPage() {
  const supabase = await createClient();
  const { tenant } = await loadPayoutsTenant(supabase);

  let sent = true;
  try {
    await sendConnectEvent({
      id: connectRefreshEventId(tenant.id, new Date()),
      name: CONNECT_ACCOUNT_REFRESH,
      data: { tenant_id: tenant.id },
    });
  } catch (err) {
    sent = false;
    console.error("[connect] could not request a refresh", {
      tenant_id: tenant.id,
      error: err instanceof Error ? err.name : "unknown",
    });
  }

  return (
    <main>
      {sent ? <meta httpEquiv="refresh" content={`5;url=${payoutsPath}`} /> : null}
      <h1>Payouts</h1>
      <p role="status">{sent ? "Checking with Stripe" : REFRESH_FAILED_TEXT}</p>
      <p>
        <Link href={payoutsPath}>Back to payouts</Link>
      </p>
    </main>
  );
}
