import { Button, Callout } from "@radix-ui/themes";
import NextLink from "next/link";
import { REFRESH_FAILED_TEXT, connectErrorLog } from "@/lib/connect";
import {
  CONNECT_ACCOUNT_REFRESH,
  connectRefreshEventId,
  sendConnectEvent,
} from "@/lib/connect-events";
import { loadPayoutsTenant } from "@/lib/connect-tenant";
import { payoutsPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/app/page-header";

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
      ...connectErrorLog(err),
    });
  }

  return (
    <main>
      {sent ? <meta httpEquiv="refresh" content={`5;url=${payoutsPath}`} /> : null}
      <PageHeader title="Payouts" />
      <Callout.Root color={sent ? "blue" : "red"} role="status" mb="4">
        <Callout.Text>{sent ? "Checking with Stripe" : REFRESH_FAILED_TEXT}</Callout.Text>
      </Callout.Root>
      <Button asChild variant="soft">
        <NextLink href={payoutsPath}>Back to payouts</NextLink>
      </Button>
    </main>
  );
}
