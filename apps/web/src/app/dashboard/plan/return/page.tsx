import { Button, Callout } from "@radix-ui/themes";
import NextLink from "next/link";
import { planPath } from "@/lib/routes";
import { PageHeader } from "@/app/page-header";

// Where Stripe Checkout returns to. It never changes the plan: only the signed webhook does.
export default async function PlanReturnPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string | string[] }>;
}) {
  const { result } = await searchParams;
  const success = result === "success";
  return (
    <main>
      <PageHeader title={success ? "Payment processing" : "Checkout cancelled"} />
      <Callout.Root color={success ? "green" : "gray"} role="status" mb="4">
        <Callout.Text>
          {success
            ? "Your payment is processing. Your plan updates in a moment."
            : "Checkout was cancelled. Nothing changed."}
        </Callout.Text>
      </Callout.Root>
      <Button asChild variant="soft">
        <NextLink href={planPath}>Back to your plan</NextLink>
      </Button>
    </main>
  );
}
