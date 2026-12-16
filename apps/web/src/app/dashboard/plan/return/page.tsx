import Link from "next/link";
import { planPath } from "@/lib/routes";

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
      <h1>{success ? "Payment processing" : "Checkout cancelled"}</h1>
      <p role="status">
        {success
          ? "Your payment is processing. Your plan updates in a moment."
          : "Checkout was cancelled. Nothing changed."}
      </p>
      <p>
        <Link href={planPath}>Back to your plan</Link>
      </p>
    </main>
  );
}
