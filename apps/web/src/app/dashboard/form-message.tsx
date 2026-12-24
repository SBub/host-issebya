"use client";

import { Button, Callout } from "@radix-ui/themes";
import { useRouter } from "next/navigation";
import type { FormState } from "@/lib/form-state";

// Re-renders the server page so the form gets the latest saved values and version as props.
function ReloadButton() {
  const router = useRouter();
  return (
    <Button type="button" size="1" variant="soft" onClick={() => router.refresh()}>
      Reload
    </Button>
  );
}

// The outcome line under a dashboard form. A conflict offers a reload of the latest version.
export function FormMessage({ state }: { state: FormState }) {
  if (!state.message) {
    return null;
  }
  if (state.status === "saved") {
    return (
      <Callout.Root color="green" role="status" size="1" mt="2">
        <Callout.Text>{state.message}</Callout.Text>
      </Callout.Root>
    );
  }
  return (
    <Callout.Root color="red" role="alert" size="1" mt="2">
      <Callout.Text>
        {state.message}
        {state.status === "conflict" ? (
          <>
            {" "}
            <ReloadButton />
          </>
        ) : null}
      </Callout.Text>
    </Callout.Root>
  );
}
