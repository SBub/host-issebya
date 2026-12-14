"use client";

import { useRouter } from "next/navigation";
import type { FormState } from "@/lib/form-state";

// Re-renders the server page so the form gets the latest saved values and version as props.
function ReloadButton() {
  const router = useRouter();
  return (
    <button type="button" onClick={() => router.refresh()}>
      Reload
    </button>
  );
}

// The outcome line under a dashboard form. A conflict offers a reload of the latest version.
export function FormMessage({ state }: { state: FormState }) {
  if (!state.message) {
    return null;
  }
  if (state.status === "saved") {
    return <p role="status">{state.message}</p>;
  }
  return (
    <p role="alert">
      {state.message}
      {state.status === "conflict" ? (
        <>
          {" "}
          <ReloadButton />
        </>
      ) : null}
    </p>
  );
}
