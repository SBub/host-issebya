import Link from "next/link";
import type { FormState } from "@/lib/form-state";

// The outcome line under a dashboard form. A conflict offers a reload of the same page.
export function FormMessage({ state, reloadHref }: { state: FormState; reloadHref?: string }) {
  if (!state.message) {
    return null;
  }
  if (state.status === "saved") {
    return <p role="status">{state.message}</p>;
  }
  return (
    <p role="alert">
      {state.message}
      {state.status === "conflict" && reloadHref ? (
        <>
          {" "}
          <Link href={reloadHref}>Reload</Link>
        </>
      ) : null}
    </p>
  );
}
